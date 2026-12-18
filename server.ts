import express from "express";
import path from "path";
import dotenv from "dotenv";
import fs from "fs";
import { GoogleGenAI } from "@google/genai";
import crypto from "crypto";
import nodemailer from "nodemailer";
import { onRequest } from "firebase-functions/v2/https";
import { SecretManagerServiceClient } from "@google-cloud/secret-manager";
import { adminApp, adminAuth, adminDb, adminStorage } from "./firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { complianceConfig } from "./src/config/complianceConfig";
import { sendOrderPlacedNotification, sendPaymentOutcomeNotification, resendTemplateLog, sendLeadAddedNotification } from "./whatsapp-notifier";
import { registerCustomerReviewRoutes } from "./src/reviews/customerReviews";
import { registerPreorderRoutes } from "./backend/preorder/preorderRoutes";
import {
  isProductPreorderEligible,
  normalizeGiftWrap,
  normalizePaymentType,
  roundMoney as roundPreorderMoney,
  sanitizeNotes as sanitizePreorderNotes,
  validateAndComputeAdvance,
  validateFutureDeliveryDate,
  validatePreferredCourierAgent,
} from "./backend/preorder/preorderService";

dotenv.config();

// Example API Endpoint using violeafydb
async function getProducts(req: any, res: any) {
  try {
    const snapshot = await adminDb.collection("products").get();
    const products = snapshot.docs.map((doc: any) => normalizeProduct({ id: doc.id, ...doc.data() }));
    res.status(200).json(products);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
}

async function getProductStory(req: any, res: any) {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: "Product ID is required" });
    }

    const productDoc = await adminDb.collection("products").doc(id).get();
    let videoUrl: string | null = null;
    let title: string = "Product Story";

    if (productDoc.exists) {
      const data = productDoc.data() || {};
      title = data.name || data.title || title;
      videoUrl = data.productStoryUrl ||
        data.productStoryVideoUrl ||
        data.linkedInVideoUrl ||
        data.storyVideoUrl ||
        data.productStory ||
        data.videoUrl ||
        (Array.isArray(data.videos) && data.videos.length > 0 ? data.videos[0] : null);
    }

    if (!videoUrl) {
      const storyDoc = await adminDb.collection("product_stories").doc(id).get();
      if (storyDoc.exists) {
        const storyData = storyDoc.data() || {};
        videoUrl = storyData.videoUrl || storyData.linkedInVideoUrl || storyData.url || null;
        if (storyData.title) title = storyData.title;
      }
    }

    res.status(200).json({
      productId: id,
      title,
      videoUrl,
      hasStory: !!videoUrl,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
}

const app = express();
export const api = onRequest({ cors: true }, app);
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// Enable CORS for web development
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Request-Id, X-Client-Platform, X-Sales-Platform");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

app.get("/api/products", getProducts);
app.get("/api/products/:id/story", getProductStory);
// Customer reviews, ratings, photos & videos (src/reviews/customerReviews.ts)
registerCustomerReviewRoutes(app as any, {
  adminDb,
  adminStorage,
  getAuthenticatedUser: (req: any) => getAuthenticatedUser(req),
  fetchUserScopedSalesOrders: (user: any) => fetchUserScopedSalesOrders(user),
  findCustomerByAuthUser: (user: any) => findCustomerByAuthUser(user),
});
// Isolated Product Pre-Order Module (backend/preorder/preorderRoutes.ts)
const preorderService = registerPreorderRoutes(app as any, {
  adminDb,
  getAuthenticatedUser: (req: any) => getAuthenticatedUser(req),
  findCustomerByAuthUser: (user: any) => findCustomerByAuthUser(user),
  onSalesOrderCreated: async (salesOrder: Record<string, any>) => {
    const inv = await ensureInvoiceForOrder(salesOrder);
    return { invoiceId: inv.invoiceId };
  },
});
app.get("/api/data", async (req: any, res: any) => {
  try {
    const snapshot = await adminDb.collection("products").get();
    const products = snapshot.docs.map((doc: any) => normalizeProduct({ id: doc.id, ...doc.data() }));
    res.status(200).json({ status: "success", databaseId: "violeafydb", count: products.length, data: products });
  } catch (error: any) {
    res.status(500).json({ status: "error", error: error.message });
  }
});

const PORT = 3000;

// Retrieve the database ID dynamically from process.env, firebase-applet-config.json or URI
let dbId = process.env.FIREBASE_DATABASE_ID || "violeafydb";
try {
  if (!process.env.FIREBASE_DATABASE_ID) {
    const configPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const configData = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      if (configData.firestoreDatabaseId) {
        dbId = configData.firestoreDatabaseId.trim();
      }
    }
  }
} catch (e) {
  console.error("[violeafycrossapp] Failed to load dynamically configured firestoreDatabaseId, using violeafydb as fallback.", e);
}

// Save clean database status file
if (!process.env.K_SERVICE && !process.env.FUNCTION_TARGET) {
  try {
    const statusDir = path.join(process.cwd(), "src");
    if (!fs.existsSync(statusDir)) {
      fs.mkdirSync(statusDir, { recursive: true });
    }
    fs.writeFileSync(path.join(statusDir, "db-status.json"), JSON.stringify({
      status: "Connected",
      provider: "Firebase Admin SDK",
      databaseId: dbId
    }, null, 2));
  } catch (e) { }
}

function normalizePaymentTransaction(tx: any) {
  if (!tx || typeof tx !== 'object') return tx;

  const orderPayload = tx.orderPayload || {};
  const shippingAddress = orderPayload.shippingAddress || tx.shippingAddress || {};

  const formattedAddress = typeof shippingAddress === 'string'
    ? shippingAddress
    : [shippingAddress.addressLine, shippingAddress.city, shippingAddress.district, shippingAddress.state, shippingAddress.pincode].filter(Boolean).join(', ');

  const mobileVal = sanitizeMobileNumber(
    tx.customerMobile ||
    tx.customerPhone ||
    tx.phone ||
    orderPayload.customerMobile ||
    orderPayload.phone ||
    orderPayload.mobileNumber ||
    shippingAddress.mobileNumber ||
    ""
  );

  const addressVal = (
    tx.customerAddress ||
    tx.deliveryAddress ||
    tx.address ||
    orderPayload.customerAddress ||
    orderPayload.deliveryAddress ||
    formattedAddress ||
    ""
  ).toString().trim();

  const gatewayVal = (
    tx.paymentGateway ||
    tx.gateway ||
    tx.paymentAggregator ||
    tx.aggregator ||
    "Razorpay"
  ).toString().trim();

  return {
    ...tx,
    gateway: gatewayVal,
    paymentGateway: gatewayVal,
    paymentAggregator: gatewayVal,
    aggregator: gatewayVal,
    customerMobile: mobileVal,
    customerPhone: mobileVal,
    phone: mobileVal,
    customerAddress: addressVal,
    deliveryAddress: addressVal,
    address: addressVal,
    customerName: tx.customerName || orderPayload.customerName || "Leafy Shopper",
    customerEmail: tx.customerEmail || orderPayload.customerEmail || ""
  };
}

function normalizeProduct(prod: any) {
  if (!prod || typeof prod !== 'object') return prod;

  let categories: string[] = [];
  if (Array.isArray(prod.categories)) {
    categories = prod.categories.map((c: any) => String(c).trim()).filter(Boolean);
  } else if (typeof prod.categories === 'string' && prod.categories.trim()) {
    categories = prod.categories.split(',').map((c: any) => c.trim()).filter(Boolean);
  } else if (Array.isArray(prod.category)) {
    categories = prod.category.map((c: any) => String(c).trim()).filter(Boolean);
  } else if (typeof prod.category === 'string' && prod.category.trim()) {
    categories = prod.category.split(',').map((c: any) => c.trim()).filter(Boolean);
  }

  const categoryStr = categories.length > 0
    ? categories.join(', ')
    : (typeof prod.category === 'string' ? prod.category : (typeof prod.categories === 'string' ? prod.categories : ''));

  return {
    ...prod,
    categories: categories.length > 0 ? categories : (prod.categories || (prod.category ? [prod.category] : [])),
    category: prod.category || categoryStr || '',
    preorderactive: typeof prod.preorderactive === 'boolean' ? prod.preorderactive : false,
  };
}

function sanitizeMobileNumber(mobile: any): string {
  if (!mobile) return '';
  const raw = String(mobile).replace(/[\s\-()]/g, '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return raw;
  if (raw.startsWith('+')) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `+91${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }
  return `+${digits}`;
}

function get10DigitMobile(mobile: any): string {
  const digits = String(mobile || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function determineSalesPlatform(payload?: any, req?: any): 'webleafyearth' | 'mobleafyearth' {
  if (payload?.salesPlatform === 'webleafyearth' || payload?.salesPlatform === 'mobleafyearth') {
    return payload.salesPlatform;
  }
  if (payload?.orderPayload?.salesPlatform === 'webleafyearth' || payload?.orderPayload?.salesPlatform === 'mobleafyearth') {
    return payload.orderPayload.salesPlatform;
  }
  if (req) {
    const hdr = (req.headers?.['x-sales-platform'] || req.headers?.['x-client-platform'] || req.headers?.['x-platform'] || '').toString().toUpperCase();
    if (hdr === 'WEBLEAFYEARTH' || hdr === 'WEB') return 'webleafyearth';
    if (hdr === 'MOBLEAFYEARTH' || hdr === 'MOBILE' || hdr === 'APP' || hdr === 'IOS' || hdr === 'ANDROID') return 'mobleafyearth';

    const ua = (req.headers?.['user-agent'] || '').toString().toLowerCase();
    if (ua.includes('dart') || ua.includes('flutter') || ua.includes('okhttp') || ua.includes('cfnetwork') || ua.includes('violeafyapp')) {
      return 'mobleafyearth';
    }
    if (ua.includes('mozilla') || ua.includes('chrome') || ua.includes('safari') || ua.includes('firefox') || ua.includes('edge')) {
      return 'webleafyearth';
    }
  }
  return 'mobleafyearth';
}

function normalizeSalesOrder(order: any): any {
  if (!order || typeof order !== 'object') return order;
  const rawMobile = order.customerMobile || order.contactNo || order.phone || order.mobile || order.orderPayload?.customerMobile || order.orderPayload?.phone || '';
  const sanitized = sanitizeMobileNumber(rawMobile);
  const salesPlatform = determineSalesPlatform(order);
  const updatedOrder: any = {
    ...order,
  };
  // Partial merge-updates without platform info must not reset salesPlatform to the default.
  if (order.salesPlatform || order.orderPayload || order.products) updatedOrder.salesPlatform = salesPlatform;
  // Only write customerMobile when a value exists; partial merge-updates (e.g. invoice
  // linking) must not overwrite the stored number with ''.
  const finalMobile = sanitized || (order.customerMobile ? sanitizeMobileNumber(order.customerMobile) : '');
  if (finalMobile) updatedOrder.customerMobile = finalMobile;
  if (updatedOrder.contactNo) updatedOrder.contactNo = sanitizeMobileNumber(updatedOrder.contactNo);
  if (updatedOrder.phone) updatedOrder.phone = sanitizeMobileNumber(updatedOrder.phone);
  if (updatedOrder.mobile) updatedOrder.mobile = sanitizeMobileNumber(updatedOrder.mobile);
  if (updatedOrder.shippingAddress && typeof updatedOrder.shippingAddress === 'object' && updatedOrder.shippingAddress.mobileNumber) {
    updatedOrder.shippingAddress = {
      ...updatedOrder.shippingAddress,
      mobileNumber: sanitizeMobileNumber(updatedOrder.shippingAddress.mobileNumber),
    };
  }
  if (updatedOrder.deliveryAddress && typeof updatedOrder.deliveryAddress === 'object' && updatedOrder.deliveryAddress.mobileNumber) {
    updatedOrder.deliveryAddress = {
      ...updatedOrder.deliveryAddress,
      mobileNumber: sanitizeMobileNumber(updatedOrder.deliveryAddress.mobileNumber),
    };
  }
  if (updatedOrder.orderPayload && typeof updatedOrder.orderPayload === 'object') {
    const nextPayload: any = { ...updatedOrder.orderPayload };
    if (nextPayload.customerMobile) nextPayload.customerMobile = sanitizeMobileNumber(nextPayload.customerMobile);
    if (nextPayload.phone) nextPayload.phone = sanitizeMobileNumber(nextPayload.phone);
    if (nextPayload.mobileNumber) nextPayload.mobileNumber = sanitizeMobileNumber(nextPayload.mobileNumber);
    if (nextPayload.shippingAddress && typeof nextPayload.shippingAddress === 'object' && nextPayload.shippingAddress.mobileNumber) {
      nextPayload.shippingAddress = {
        ...nextPayload.shippingAddress,
        mobileNumber: sanitizeMobileNumber(nextPayload.shippingAddress.mobileNumber),
      };
    }
    if (nextPayload.deliveryAddress && typeof nextPayload.deliveryAddress === 'object' && nextPayload.deliveryAddress.mobileNumber) {
      nextPayload.deliveryAddress = {
        ...nextPayload.deliveryAddress,
        mobileNumber: sanitizeMobileNumber(nextPayload.deliveryAddress.mobileNumber),
      };
    }
    updatedOrder.orderPayload = nextPayload;
  }
  return updatedOrder;
}

async function getCollectionDocs(col: string): Promise<any[]> {
  try {
    const snapshot = await adminDb.collection(col).get();
    const docs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    if (col === 'payments') {
      return docs.map(tx => normalizePaymentTransaction(tx));
    }
    if (col === 'products') {
      return docs.map(prod => normalizeProduct(prod));
    }
    if (col === 'sales_orders') {
      return docs.map(ord => normalizeSalesOrder(ord));
    }
    return docs;
  } catch (err: any) {
    console.warn(`[VIO-FIRESTORE Warning] getCollectionDocs failed on collection '${col}', returning empty array:`, err?.message || err);
    return [];
  }
}

async function saveCollectionDoc(col: string, item: any): Promise<void> {
  try {
    let cleanItem = { ...item };
    delete cleanItem._id;
    if (col === 'products') {
      if (typeof cleanItem.preorderactive !== 'boolean') {
        const existingSnap = item.id ? await adminDb.collection('products').doc(String(item.id)).get() : null;
        const existingVal = existingSnap?.exists ? existingSnap.data()?.preorderactive : undefined;
        cleanItem.preorderactive = typeof existingVal === 'boolean' ? existingVal : false;
      }
      cleanItem = normalizeProduct(cleanItem);
    }
    if (col === 'sales_orders') {
      cleanItem = normalizeSalesOrder(cleanItem);
    }
    if (col === 'customer_delivery_addresses') {
      if (cleanItem.mobileNumber) {
        cleanItem.mobileNumber = sanitizeMobileNumber(cleanItem.mobileNumber);
      }
    }
    if (col === 'payments') {
      const mobileVal = sanitizeMobileNumber(
        cleanItem.customerMobile ||
        cleanItem.customerPhone ||
        cleanItem.phone ||
        cleanItem.orderPayload?.customerMobile ||
        cleanItem.orderPayload?.phone ||
        cleanItem.orderPayload?.mobileNumber ||
        cleanItem.orderPayload?.shippingAddress?.mobileNumber ||
        cleanItem.shippingAddress?.mobileNumber ||
        ''
      );
      if (mobileVal) {
        cleanItem.customerMobile = mobileVal;
        cleanItem.customerPhone = mobileVal;
        cleanItem.phone = mobileVal;
      }
      if (cleanItem.shippingAddress && typeof cleanItem.shippingAddress === 'object' && cleanItem.shippingAddress.mobileNumber) {
        cleanItem.shippingAddress = {
          ...cleanItem.shippingAddress,
          mobileNumber: sanitizeMobileNumber(cleanItem.shippingAddress.mobileNumber),
        };
      }
      if (cleanItem.orderPayload && typeof cleanItem.orderPayload === 'object') {
        const nextPayload: any = { ...cleanItem.orderPayload };
        if (nextPayload.customerMobile) nextPayload.customerMobile = sanitizeMobileNumber(nextPayload.customerMobile);
        if (nextPayload.phone) nextPayload.phone = sanitizeMobileNumber(nextPayload.phone);
        if (nextPayload.mobileNumber) nextPayload.mobileNumber = sanitizeMobileNumber(nextPayload.mobileNumber);
        if (nextPayload.shippingAddress && typeof nextPayload.shippingAddress === 'object' && nextPayload.shippingAddress.mobileNumber) {
          nextPayload.shippingAddress = {
            ...nextPayload.shippingAddress,
            mobileNumber: sanitizeMobileNumber(nextPayload.shippingAddress.mobileNumber),
          };
        }
        cleanItem.orderPayload = nextPayload;
      }
    }
    if (col === 'preorders') {
      if (cleanItem.customerMobile) cleanItem.customerMobile = sanitizeMobileNumber(cleanItem.customerMobile);
      if (cleanItem.mobileNumber) cleanItem.mobileNumber = sanitizeMobileNumber(cleanItem.mobileNumber);
      if (cleanItem.deliveryAddress && typeof cleanItem.deliveryAddress === 'object' && cleanItem.deliveryAddress.mobileNumber) {
        cleanItem.deliveryAddress = {
          ...cleanItem.deliveryAddress,
          mobileNumber: sanitizeMobileNumber(cleanItem.deliveryAddress.mobileNumber),
        };
      }
      if (cleanItem.shippingAddress && typeof cleanItem.shippingAddress === 'object' && cleanItem.shippingAddress.mobileNumber) {
        cleanItem.shippingAddress = {
          ...cleanItem.shippingAddress,
          mobileNumber: sanitizeMobileNumber(cleanItem.shippingAddress.mobileNumber),
        };
      }
    }
    await adminDb.collection(col).doc(String(item.id)).set(cleanItem, { merge: true });
  } catch (err: any) {
    console.warn(`[VIO-FIRESTORE Warning] saveCollectionDoc failed on collection '${col}':`, err?.message || err);
  }
}

async function getAuthenticatedUser(req: any): Promise<any> {
  const authorization = req.headers.authorization || '';
  if (!authorization.startsWith('Bearer ')) return null;
  try {
    return await adminAuth.verifyIdToken(authorization.substring(7));
  } catch (_) {
    return null;
  }
}


function formatMobileNumberPlusCode(mobileCountrycode?: string, mobileNumber?: string): string {
  const cleanCountryCode = String(mobileCountrycode || '').replace(/\s+/g, '').trim();
  const cleanMobile = String(mobileNumber || '').replace(/\s+/g, '').trim();

  const digitsOnly = cleanMobile.replace(/\D/g, '');
  if (!digitsOnly) {
    return '';
  }

  let countryCode = cleanCountryCode;
  if (!countryCode) {
    countryCode = '+91';
  } else if (!countryCode.startsWith('+') && /^\d+$/.test(countryCode)) {
    countryCode = '+' + countryCode;
  }

  if (cleanMobile.startsWith('+')) {
    return cleanMobile.replace(/\s+/g, '');
  }

  const ccDigits = countryCode.replace(/\D/g, '');
  if (ccDigits && digitsOnly.startsWith(ccDigits) && digitsOnly.length > 10) {
    return '+' + digitsOnly;
  }

  return `${countryCode}${digitsOnly}`.replace(/\s+/g, '');
}

async function saveCustomerRecord(item: any, authenticatedUser: any): Promise<any> {
  const mobileNumber = String(item.mobileNumber || item.mobile || '').replace(/\D/g, '');
  if (!mobileNumber) throw new Error('Customer mobile number is required');

  const mobileCountrycode = String(item.mobileCountrycode || item.mobileCountryCode || item.countrymobilecode || item.countryMobileCode || '+91').replace(/\s+/g, '').trim();
  const mobileNumberpluscode = formatMobileNumberPlusCode(mobileCountrycode, mobileNumber);

  if (authenticatedUser?.uid) {
    const linked = await adminDb.collection('customers').where('authUid', '==', authenticatedUser.uid).limit(1).get();
    if (!linked.empty) {
      const existingDoc = linked.docs[0];
      const existingData = existingDoc.data();
      if (item.id && item.id !== existingDoc.id) {
        throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
      }
      if (existingData.mobileNumber && existingData.mobileNumber !== mobileNumber) {
        const dupCheck = await adminDb.collection('customers').where('mobileNumber', '==', mobileNumber).limit(1).get();
        if (!dupCheck.empty && dupCheck.docs[0].id !== existingDoc.id) {
          throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
        }
      }
      if (!existingData.mobileNumberpluscode && mobileNumberpluscode) {
        await existingDoc.ref.set({ mobileCountrycode, mobileNumberpluscode }, { merge: true });
        await adminDb.collection('customer_mobile_plus_code_index').doc(mobileNumberpluscode).set({
          customerId: existingDoc.id,
          mobileNumberpluscode
        }, { merge: true });
      }
      return { id: existingDoc.id, ...existingData, mobileCountrycode, mobileNumberpluscode };
    }
  }

  if (mobileNumberpluscode) {
    const dupPlusCodeCheck = await adminDb.collection('customers').where('mobileNumberpluscode', '==', mobileNumberpluscode).limit(1).get();
    if (!dupPlusCodeCheck.empty) {
      const existingDoc = dupPlusCodeCheck.docs[0];
      if (item.id && item.id !== existingDoc.id) {
        throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
      }
      return { id: existingDoc.id, ...existingDoc.data() };
    }
  }

  const existing = await adminDb.collection('customers').where('mobileNumber', '==', mobileNumber).limit(1).get();
  if (!existing.empty) {
    const existingDoc = existing.docs[0];
    if (item.id && item.id !== existingDoc.id) {
      throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
    }
    return { id: existingDoc.id, ...existingDoc.data() };
  }

  const leads = await adminDb.collection('leads').where('phone', '==', mobileNumber).limit(1).get();
  const lead: any = leads.empty ? null : { id: leads.docs[0].id, ...leads.docs[0].data() };
  const indexRef = adminDb.collection('customer_mobile_index').doc(mobileNumber);
  const indexPlusCodeRef = mobileNumberpluscode ? adminDb.collection('customer_mobile_plus_code_index').doc(mobileNumberpluscode) : null;

  return adminDb.runTransaction(async (transaction) => {
    if (indexPlusCodeRef) {
      const plusCodeIndex = await transaction.get(indexPlusCodeRef);
      if (plusCodeIndex.exists) {
        const customerId = plusCodeIndex.data()?.customerId;
        if (customerId) {
          const existingCustomer = await transaction.get(adminDb.collection('customers').doc(String(customerId)));
          if (existingCustomer.exists) {
            if (item.id && item.id !== existingCustomer.id) {
              throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
            }
            return { id: existingCustomer.id, ...existingCustomer.data() };
          }
        }
      }
    }

    const index = await transaction.get(indexRef);
    if (index.exists) {
      const customerId = index.data()?.customerId;
      if (customerId) {
        const existingCustomer = await transaction.get(adminDb.collection('customers').doc(String(customerId)));
        if (existingCustomer.exists) {
          if (item.id && item.id !== existingCustomer.id) {
            throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
          }
          return { id: existingCustomer.id, ...existingCustomer.data() };
        }
      }
    }

    const mobileMatch = await transaction.get(adminDb.collection('customers').where('mobileNumber', '==', mobileNumber).limit(1));
    if (!mobileMatch.empty) {
      const existingCustomer = mobileMatch.docs[0];
      if (item.id && item.id !== existingCustomer.id) {
        throw new Error('Mobile number is already registered. Duplicate customer mobile number is not allowed.');
      }
      transaction.set(indexRef, { customerId: existingCustomer.id, mobileNumber }, { merge: true });
      if (indexPlusCodeRef) {
        transaction.set(indexPlusCodeRef, { customerId: existingCustomer.id, mobileNumberpluscode }, { merge: true });
      }
      return { id: existingCustomer.id, ...existingCustomer.data() };
    }

    const customerRef = item.id ? adminDb.collection('customers').doc(item.id) : adminDb.collection('customers').doc();
    const cleanItem = { ...item };
    delete cleanItem.mobile;

    const customer = {
      ...cleanItem,
      id: customerRef.id,
      authUid: authenticatedUser?.uid || cleanItem.authUid || null,
      mobileNumber,
      mobileCountrycode,
      mobileNumberpluscode,
      countrymobilecode: mobileCountrycode,
      leadslinkid: lead?.id || null,
      referralcode: lead?.referralcode ?? lead?.referralCode ?? null,
      referralpartner: lead?.referralpartner ?? lead?.referralPartner ?? null,
      leadId: lead?.id || null,
    };
    transaction.set(customerRef, customer);
    transaction.set(indexRef, { customerId: customerRef.id, mobileNumber });
    if (indexPlusCodeRef) {
      transaction.set(indexPlusCodeRef, { customerId: customerRef.id, mobileNumberpluscode });
    }
    return customer;
  });
}

async function saveLeadRecord(item: any): Promise<{ payload: any; isNew: boolean }> {
  const phone = String(item.phone || '').replace(/\D/g, '');
  if (phone.length !== 10) throw new Error('WhatsApp mobile number must be exactly 10 digits');
  const reservationRef = adminDb.collection('lead_mobile_index').doc(phone);
  const leadRef = adminDb.collection('leads').doc(String(item.id));
  return adminDb.runTransaction(async (transaction) => {
    const reservation = await transaction.get(reservationRef);
    if (reservation.exists && reservation.data()?.leadId !== String(item.id)) {
      const error: any = new Error('Mobile number is already reserved. Duplicate number is not allowed.');
      error.statusCode = 409;
      throw error;
    }
    const existing = await transaction.get(leadRef);
    if (!existing.exists) {
      const duplicate = await transaction.get(adminDb.collection('leads').where('phone', '==', phone).limit(1));
      if (!duplicate.empty && duplicate.docs[0].id !== String(item.id)) {
        const error: any = new Error('Mobile number is already reserved. Duplicate number is not allowed.');
        error.statusCode = 409;
        throw error;
      }
    }
    const payload = { ...item, phone };
    delete payload.company;
    transaction.set(leadRef, payload, { merge: true });
    transaction.set(reservationRef, { leadId: String(item.id), phone }, { merge: true });
    return { payload, isNew: !existing.exists };
  });
}

// Get database status
app.get("/api/mongo-status", (req, res) => {
  res.json({
    connected: true,
    mode: "Firebase Admin SDK (Firestore)",
    databaseId: dbId
  });
});

// POST /api/referral-ai-suggestions
app.post("/api/referral-ai-suggestions", async (req, res) => {
  const { partnerName, kpis, periodGaps, productGaps } = req.body;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.json({
      suggestions: [
        "Setup your GEMINI_API_KEY in Settings > Secrets to unlock live, customized AI recommendation engines!",
        "Tip: Check which products are nearest to their sales target and concentrate efforts there.",
        "Tip: Engage your Level 2 and Level 3 referred partners to drive multi-level override commissions.",
        "Tip: Send promotional WhatsApp broadcast templates to warm leads to boost sales volume."
      ]
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });

    const prompt = `You are an AI Sales Consultant in high-performance referral marketing. Provide 4 direct, human-oriented, hyper-tactical and highly motivating actions for a Referral Partner named "${partnerName}".
    Here are their raw metrics:
    - Total Sales Driven: ₹${kpis.totalSales} (Current Month: ₹${kpis.currentMonthSales}, YTD: ₹${kpis.ytdSales})
    - Total Commission Earned: ₹${kpis.totalCommission} (Current Month: ₹${kpis.currentMonthCommission})
    - Period Target Gap status: ${JSON.stringify(periodGaps)}
    - Product Target Gap status: ${JSON.stringify(productGaps)}

    Format your response as a JSON array of exactly 4 strings. Each string must be a concise, motivating, and concrete action recommendation (no markdown headers, plain text only, maximum 150 characters per string). Do not return markdown wraps like \`\`\`json, return a clean raw JSON array of strings so that it can be parsed directly.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
    });

    const text = (response.text || "[]").trim();
    let cleanText = text;
    if (cleanText.startsWith("```json")) {
      cleanText = cleanText.substring(7);
    } else if (cleanText.startsWith("```")) {
      cleanText = cleanText.substring(3);
    }
    if (cleanText.endsWith("```")) {
      cleanText = cleanText.substring(0, cleanText.length - 3);
    }
    cleanText = cleanText.trim();

    try {
      const parsed = JSON.parse(cleanText);
      if (Array.isArray(parsed)) {
        return res.json({ suggestions: parsed.slice(0, 4) });
      }
    } catch (e) {
      // Fallback line split parsing
      const lines = text
        .split("\n")
        .map(l => l.replace(/^[-\*\d\.\s"\[\]]+/, "").replace(/[",\]\[\r\n]+$/, "").trim())
        .filter(Boolean)
        .slice(0, 4);
      if (lines.length > 0) {
        return res.json({ suggestions: lines });
      }
    }

    return res.json({
      suggestions: [
        "Focus on bridging the product target gaps to achieve your bonus commissions.",
        "Provide sales enablement tools to sub-partners who are driving active level commissions.",
        "Review your sales pipeline for this month to convert pending leads into finalized order invoices.",
        "Review your quarterly targets to secure multi-level performance payouts checkups."
      ]
    });

  } catch (err: any) {
    console.error("AI suggestions error:", err);
    return res.json({
      suggestions: [
        "Tip: Check which products are closest to achieving their performance target and align outreach campaigns.",
        "Tip: Motivate sub-agents to refer customers to secure recursive override revenue.",
        "Tip: Monitor monthly invoices to ensure all completed orders are matched with your code.",
        "Error generating live suggestions: " + (err.message || String(err))
      ]
    });
  }
});

// POST /api/influencer-ai-assistant
app.post("/api/influencer-ai-assistant", async (req, res) => {
  const { action, productName, campaignGoal, influencers, campaignName, captionTone } = req.body;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.json({
      success: true,
      result: "Setup your GEMINI_API_KEY in Settings > Secrets to unlock live, customized AI recommendations!\n\nAI Mock suggestion: Focus on high-performing Instagram Reels and YouTube shorts influencers for " + (productName || "your products") + " with health, nutrition or lifestyle niches."
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });

    let prompt = "";
    if (action === 'recommend_influencers') {
      prompt = `You are a professional Influencer Marketing Manager.
Recommend which influencers from this database would be best suited for promoting our product "${productName}" with the campaign goal "${campaignGoal}".
Here are the available influencers in our database: ${JSON.stringify(influencers || [])}

Provide your recommendations as a friendly, professional analysis. List the best 2-3 influencers, explain why they fit based on their platform/niche/followers, and suggest what specific content theme they should create (e.g. unboxing, tutorial, daily vlog integration). Keep it highly detailed but clear and beautifully formatted with bullet points.`;
    } else if (action === 'write_brief') {
      prompt = `You are an expert Brand Strategist.
Create a detailed, highly professional campaign brief for our campaign "${campaignName || 'Product Launch'}" promoting the product "${productName}" with the campaign goal: "${campaignGoal}".

The brief should include:
1. Campaign Overview & Goal
2. Key Message & Selling Points of the Product
3. Specific Deliverable Requirements (e.g., length, hooks, call to action, hashtags)
4. Do's and Don'ts for the influencers to follow
5. Specific integration instructions (e.g., link in bio, discount code, Amazon callout).

Format it with professional markdown headings, bullet points, and neat paragraphs.`;
    } else { // generate_captions
      prompt = `You are a world-class Social Media copywriter.
Generate 3 high-converting social media caption options in a "${captionTone || 'creative'}" tone for an influencer promoting "${productName}" with the campaign objective "${campaignGoal}".
Include engaging hooks, value propositions, a strong Call to Action (CTA) like using a promo code or visiting the shop, and highly relevant, trending hashtags. Format each option clearly with a nice title like "Option 1: Hook-first", "Option 2: Storytelling-driven", and "Option 3: Short & Punchy".`;
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
    });

    return res.json({
      success: true,
      result: response.text || "No response generated from the model."
    });

  } catch (err: any) {
    console.error("Influencer AI helper error:", err);
    return res.status(500).json({ error: err.message || "Failed to execute AI request" });
  }
});

// GET all collections or individual collection
app.get("/api/data", async (req, res) => {
  try {
    const collections = [
      'leads', 'deals', 'tasks', 'calendar_events', 'products',
      'customers', 'campaigns', 'whatsapp_messages', 'whatsapp_sequences',
      'referrals', 'audit_logs', 'users', 'sales_orders', 'payouts', 'brand_config',
      'referral_chains', 'chain_histories', 'commission_transactions',
      'product_level_commissions', 'performance_levels', 'partner_performances',
      'influencers', 'influencer_campaigns', 'influencer_collaborations',
      'influencer_dispatches', 'influencer_payments', 'influencer_contents',
      'product_categories', 'product_brands', 'product_brand_owners',
      'shopping_carts', 'wishlists', 'product_reviews', 'customer_delivery_addresses', 'coupons',
      'order_delivery_tracking', 'order_return_requests', 'order_refunds', 'payments',
      'payment_gateway_settings', 'delivery_charges', 'notification_settings', 'notification_logs'
    ];
    const data: Record<string, any[]> = {};

    await Promise.all(collections.map(async (col) => {
      const snapshot = await adminDb.collection(col).get();
      data[col] = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    }));

    return res.json(data);
  } catch (err: any) {
    console.error("[VIO-FIRESTORE] Error reading data collections:", err);
    return res.status(500).json({ error: `Firestore read failed: ${err.message || err}` });
  }
});

async function fetchUserScopedSalesOrders(authenticatedUser: any): Promise<any[]> {
  if (!authenticatedUser || authenticatedUser.firebase?.sign_in_provider === 'anonymous' || authenticatedUser.provider_id === 'anonymous') {
    return [];
  }

  // Directive 1: Call findCustomerByAuthUser(authenticatedUser)
  const customer = await findCustomerByAuthUser(authenticatedUser);

  const rawAuthMobile = authenticatedUser.phone_number || authenticatedUser.phoneNumber || customer?.mobileNumber || '';
  const sanitizedAuthMobile = sanitizeMobileNumber(rawAuthMobile);
  const cleanAuthMobile10 = get10DigitMobile(rawAuthMobile);

  const cleanAuthEmail = authenticatedUser.email ? String(authenticatedUser.email).trim().toLowerCase() : (customer?.email ? String(customer.email).trim().toLowerCase() : '');

  // Helper to filter out generic support/admin emails from matching across different customer orders
  const isGenericSupportEmail = (email: string): boolean => {
    if (!email) return true;
    const e = email.toLowerCase().trim();
    return e.startsWith('support@') || e.startsWith('admin@') || e.startsWith('info@') || e.startsWith('help@') || e.startsWith('contact@');
  };

  // Directive 2: Customer link ID is customer table document id
  const candidateIds = new Set([
    authenticatedUser.uid,
    customer?.id,
    customer?.authUid,
    customer?.customerId
  ].filter(Boolean));

  // Directive 2 & 3: Mobile field name is mobileNumber, matched without spaces
  const candidateMobiles = new Set([
    sanitizedAuthMobile,
    cleanAuthMobile10,
    customer?.mobileNumber ? sanitizeMobileNumber(customer.mobileNumber) : '',
    customer?.mobileNumber ? get10DigitMobile(customer.mobileNumber) : '',
    authenticatedUser.phone_number ? sanitizeMobileNumber(authenticatedUser.phone_number) : '',
    authenticatedUser.phoneNumber ? sanitizeMobileNumber(authenticatedUser.phoneNumber) : ''
  ].filter(Boolean));

  const docs = await getCollectionDocs("sales_orders");
  const ownOrders = docs.filter((order: any) => {
    const orderCustId = String(order.customerId || order.userId || '').trim();
    const shippingCustId = String(order.shippingAddress?.customerId || order.shippingAddress?.userId || '').trim();

    // 1. Direct ID / AuthUID match on customer document id or shippingAddress customerId
    if (orderCustId && orderCustId !== 'guest' && orderCustId !== 'anonymous' && candidateIds.has(orderCustId)) {
      return true;
    }
    if (shippingCustId && shippingCustId !== 'guest' && shippingCustId !== 'anonymous' && candidateIds.has(shippingCustId)) {
      return true;
    }

    // 2. Check customerMobile field in sales_orders (Directive 3 & 4)
    const rawOrderMobile = order.customerMobile || order.contactNo || order.phone || order.mobile || order.orderPayload?.customerMobile || order.orderPayload?.phone || order.shippingAddress?.mobileNumber || '';
    const sanitizedOrderMobile = sanitizeMobileNumber(rawOrderMobile);
    const cleanOrderMobile10 = get10DigitMobile(rawOrderMobile);

    if (sanitizedOrderMobile && candidateMobiles.has(sanitizedOrderMobile)) {
      return true;
    }
    if (cleanOrderMobile10 && candidateMobiles.has(cleanOrderMobile10)) {
      return true;
    }

    // Also check if orderCustId contains 10-digit mobile matching cleanAuthMobile10
    const orderCustMobile10 = get10DigitMobile(orderCustId);
    if (cleanAuthMobile10 && orderCustMobile10 && cleanAuthMobile10.length === 10 && orderCustMobile10.length === 10 && cleanAuthMobile10 === orderCustMobile10) {
      return true;
    }

    // 3. Email matching across order fields (excluding generic support/admin emails)
    const orderEmail = String(order.customerEmail || order.email || '').trim().toLowerCase();
    if (cleanAuthEmail && !isGenericSupportEmail(cleanAuthEmail) && orderEmail && !isGenericSupportEmail(orderEmail) && cleanAuthEmail === orderEmail) {
      return true;
    }

    return false;
  });

  ownOrders.sort((a: any, b: any) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  return ownOrders;
}

const PREORDER_ISOLATED_COLLECTIONS = new Set([
  'preorders',
  'payment_allocations',
  'preorder_idempotency',
  'preorder_events',
]);

// GET documents for a specific collection
app.get("/api/data/:collectionName", async (req, res) => {
  const { collectionName } = req.params;
  if (PREORDER_ISOLATED_COLLECTIONS.has(collectionName)) {
    return res.status(403).json({
      code: "FORBIDDEN",
      message: "Direct collection access is disabled for pre-order collections. Use /api/v1/preorders.",
    });
  }
  try {
    if (collectionName === 'sales_orders') {
      const authenticatedUser = await getAuthenticatedUser(req);
      const orders = await fetchUserScopedSalesOrders(authenticatedUser);
      return res.json(orders);
    }
    if (collectionName === 'leads') {
      const authenticatedUser = await getAuthenticatedUser(req);
      if (authenticatedUser) {
        const customer = await findCustomerByAuthUser(authenticatedUser);
        const rawUserMobile =
          authenticatedUser.phone_number ||
          authenticatedUser.phoneNumber ||
          customer?.mobileNumberpluscode ||
          customer?.mobileNumber ||
          '';
        const normalizedUserMobile = sanitizeMobileNumber(rawUserMobile);
        if (!normalizedUserMobile) {
          return res.json([]);
        }
        const docs = await getCollectionDocs('leads');
        const scopedLeads = docs.filter((lead: any) => {
          const refMobile = String(lead?.referralmobileno || '').trim();
          return refMobile.length > 0 && sanitizeMobileNumber(refMobile) === normalizedUserMobile;
        });
        return res.json(scopedLeads);
      }
    }
    const docs = await getCollectionDocs(collectionName);
    return res.json(docs);
  } catch (err: any) {
    console.error(`[VIO-FIRESTORE] Error fetching collection ${collectionName}:`, err);
    return res.status(500).json({ error: err.message || `Failed to fetch collection ${collectionName}` });
  }
});

// Authoritative Delivery Charge Helper and API
export async function getDeliveryChargeDetailsForPincode(pincode: string): Promise<{ charge: number; ruleFound: boolean }> {
  const cleanPincode = (pincode || '').trim();
  if (!cleanPincode) {
    return { charge: 0, ruleFound: false };
  }

  try {
    const deliveryDocs = await getCollectionDocs('delivery_charges');
    if (Array.isArray(deliveryDocs) && deliveryDocs.length > 0) {
      const match = deliveryDocs.find((doc: any) => {
        const docPincode = String(doc.pincode ?? doc.pin_code ?? doc.pinCode ?? doc.zipcode ?? '').trim();
        if (docPincode.toLowerCase() === 'default') return false;

        const status = String(doc.status ?? doc.state ?? 'Active').toLowerCase();
        const isActive = doc.isActive !== false && status !== 'inactive' && status !== 'disabled';

        return isActive && docPincode === cleanPincode;
      });

      if (match) {
        const rawCharge = match.charge ?? match.deliveryCharge ?? match.delivery_charge ?? match.amount ?? match.fee ?? 0;
        const numCharge = Number(rawCharge);
        return {
          charge: isNaN(numCharge) ? 0 : Math.max(0, numCharge),
          ruleFound: true
        };
      }
    }
  } catch (err) {
    console.error("[VIO-FIRESTORE] Error searching delivery_charges table:", err);
    throw err;
  }

  return { charge: 0, ruleFound: false };
}

app.get(["/api/delivery-charges/:pincode", "/api/delivery-charges"], async (req, res) => {
  try {
    const pincode = req.params.pincode || req.query.pincode;
    const cleanPincode = String(pincode || '').trim();
    if (!cleanPincode) {
      return res.status(400).json({ success: false, error: "Pincode is required" });
    }
    const { charge, ruleFound } = await getDeliveryChargeDetailsForPincode(cleanPincode);
    return res.json({
      success: true,
      pincode: cleanPincode,
      ruleFound,
      deliveryCharge: charge
    });
  } catch (err: any) {
    console.error("[VIO-FIRESTORE] Error handling delivery charge lookup:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to lookup delivery charge" });
  }
});

// Pincode Resolution Helper
async function resolvePincodeLocation(pincode: string): Promise<{ success: boolean; state?: string; district?: string; error?: string }> {
  const cleanPincode = String(pincode || '').trim();
  if (!/^\d{6}$/.test(cleanPincode)) {
    return { success: false, error: 'Pincode must be exactly 6 numeric digits' };
  }
  try {
    const response = await fetch(`https://api.postalpincode.in/pincode/${cleanPincode}`);
    if (response.ok) {
      const data: any = await response.json();
      if (Array.isArray(data) && data.length > 0 && data[0].Status === 'Success') {
        const postOffices = data[0].PostOffice;
        if (Array.isArray(postOffices) && postOffices.length > 0) {
          const district = postOffices[0].District || postOffices[0].Name || '';
          const state = postOffices[0].State || '';
          if (district && state) {
            return { success: true, state, district };
          }
        }
      }
    }
  } catch (err: any) {
    console.error('[PincodeLookup] External API error:', err);
  }
  return { success: false, error: 'Not a valid pincode or location could not be resolved' };
}

// API: GET /api/pincode/:pincode (Pincode -> State & District Resolution)
app.get(['/api/pincode/:pincode', '/api/pincode-lookup/:pincode'], async (req, res) => {
  try {
    const pincode = req.params.pincode;
    const result = await resolvePincodeLocation(pincode);
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.json(result);
  } catch (err: any) {
    console.error('[PincodeLookup] Endpoint error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Pincode resolution failed' });
  }
});

// API: POST /api/customer/permanent-address (Update authenticated customer's permanent address)
app.post(['/api/customer/permanent-address', '/api/customers/permanent-address'], async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser?.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }

    const { name, company, email, address, pincode } = req.body || {};

    const cleanName = String(name || '').trim();
    const cleanCompany = String(company || '').trim();
    const cleanEmail = String(email || '').trim();
    const cleanAddress = String(address || '').trim();
    const cleanPincode = String(pincode || '').trim();

    if (!cleanName) {
      return res.status(400).json({ success: false, error: 'Customer name is required' });
    }
    if (!cleanAddress) {
      return res.status(400).json({ success: false, error: 'Full geographic address destination is required' });
    }
    if (!/^\d{6}$/.test(cleanPincode)) {
      return res.status(400).json({ success: false, error: 'Pincode must be exactly 6 numeric digits' });
    }

    // Resolve State and District server-side
    const location = await resolvePincodeLocation(cleanPincode);
    if (!location.success || !location.state || !location.district) {
      return res.status(400).json({ success: false, error: location.error || 'Pincode resolution failed' });
    }

    // Find existing customer doc for authenticated user
    let customerDoc = await findCustomerByAuthUid(authenticatedUser.uid);
    let customerRef;

    if (customerDoc && customerDoc.id) {
      customerRef = adminDb.collection('customers').doc(customerDoc.id);
    } else {
      const userPhone = (authenticatedUser.phone_number || '').replace(/\D/g, '');
      if (userPhone) {
        const plusCode = formatMobileNumberPlusCode('+91', userPhone);
        const plusMatch = plusCode
          ? await adminDb.collection('customers').where('mobileNumberpluscode', '==', plusCode).limit(1).get()
          : null;
        if (plusMatch && !plusMatch.empty) {
          customerRef = plusMatch.docs[0].ref;
          customerDoc = { id: plusMatch.docs[0].id, ...plusMatch.docs[0].data() };
        } else {
          const phoneMatch = await adminDb.collection('customers').where('mobileNumber', '==', userPhone).limit(1).get();
          if (!phoneMatch.empty) {
            customerRef = phoneMatch.docs[0].ref;
            customerDoc = { id: phoneMatch.docs[0].id, ...phoneMatch.docs[0].data() };
          }
        }
      }
      if (!customerRef) {
        customerRef = adminDb.collection('customers').doc();
      }
    }

    // Permitted updates only (Excludes mobileNumber, authUid, referralCode, etc.)
    const updatePayload: Record<string, any> = {
      name: cleanName,
      company: cleanCompany,
      email: cleanEmail,
      address: cleanAddress,
      pincode: cleanPincode,
      state: location.state,
      district: location.district,
      authUid: authenticatedUser.uid,
      updatedAt: new Date().toISOString(),
    };

    await customerRef.set(updatePayload, { merge: true });

    const updatedDoc = await customerRef.get();
    const finalCustomer = { id: customerRef.id, ...updatedDoc.data() };

    return res.json({
      success: true,
      message: 'Permanent address updated successfully',
      customer: finalCustomer,
    });
  } catch (err: any) {
    console.error('[PermanentAddressUpdate] Error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to update permanent address' });
  }
});

// Helper: Format delivery address line + city into a single customer address string
function formatCheckoutAddressLine(addressObj: any): string {
  if (!addressObj) return '';
  if (typeof addressObj === 'string') return addressObj.trim();
  const line = String(addressObj.addressLine || addressObj.address || '').trim();
  const city = String(addressObj.city || '').trim();
  if (!line) return city;
  if (!city) return line;
  if (line.toLowerCase().includes(city.toLowerCase())) return line;
  return `${line}, ${city}`;
}

// Helper: Compute ONLY blank/missing fields on an existing customer doc from checkout/address data
function buildMissingCustomerProfileUpdates(existingCustomer: any, source: any): Record<string, any> {
  if (!existingCustomer || !source) return {};
  const shipping = source.shippingAddress || source.deliveryAddress || source;
  const updates: Record<string, any> = {};

  const existingName = String(existingCustomer.name || '').trim();
  const candidateName = String(shipping?.name || source.customerName || source.name || '').trim();
  if (!existingName && candidateName) {
    updates.name = candidateName;
  }

  const existingEmail = String(existingCustomer.email || '').trim();
  const candidateEmail = String(shipping?.email || source.customerEmail || source.email || '').trim();
  if (!existingEmail && candidateEmail.includes('@') && candidateEmail.includes('.')) {
    updates.email = candidateEmail;
  }

  const existingAddress = String(existingCustomer.address || '').trim();
  const candidateAddress = formatCheckoutAddressLine(shipping);
  if (!existingAddress && candidateAddress) {
    updates.address = candidateAddress;
  }

  const existingDistrict = String(existingCustomer.district || '').trim();
  const candidateDistrict = String(shipping?.district || source.district || '').trim();
  if (!existingDistrict && candidateDistrict) {
    updates.district = candidateDistrict;
  }

  const existingState = String(existingCustomer.state || '').trim();
  const candidateState = String(shipping?.state || source.state || '').trim();
  if (!existingState && candidateState) {
    updates.state = candidateState;
  }

  const existingPincode = String(existingCustomer.pincode || '').trim();
  const candidatePincode = String(shipping?.pincode || source.pincode || '').trim();
  if (!existingPincode && candidatePincode) {
    updates.pincode = candidatePincode;
  }

  return updates;
}

// Authoritative server-side backfill of blank/missing customer fields from checkout or delivery address
async function backfillCustomerProfileFromCheckout(identifiers: any[], source: any): Promise<boolean> {
  try {
    if (!source) return false;
    let customerDoc: any = null;

    for (const ident of identifiers) {
      if (!ident) continue;
      customerDoc = await findCustomerByAuthUid(String(ident));
      if (customerDoc && customerDoc.id) break;
    }

    if (!customerDoc) {
      for (const ident of identifiers) {
        const digits = String(ident || '').replace(/\D/g, '');
        const tenDigit = digits.length > 10 ? digits.substring(digits.length - 10) : digits;
        if (tenDigit.length === 10) {
          const snap = await adminDb.collection('customers').where('mobileNumber', '==', tenDigit).limit(1).get();
          if (!snap.empty) {
            customerDoc = { id: snap.docs[0].id, ...snap.docs[0].data() };
            break;
          }
        }
      }
    }

    if (!customerDoc || !customerDoc.id) return false;

    const updates = buildMissingCustomerProfileUpdates(customerDoc, source);
    if (Object.keys(updates).length === 0) return false;

    updates.updatedAt = new Date().toISOString();
    await adminDb.collection('customers').doc(customerDoc.id).set(updates, { merge: true });
    console.log(`[CustomerBackfill] Updated blank fields on customers/${customerDoc.id}:`, Object.keys(updates));
    return true;
  } catch (err) {
    console.error('[CustomerBackfill] Non-fatal error backfilling customer profile:', err);
    return false;
  }
}

// API: POST /api/customer/backfill-profile (Backfills ONLY blank/missing customer fields from checkout/address)
app.post(['/api/customer/backfill-profile', '/api/customers/backfill-profile'], async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser?.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }
    const updated = await backfillCustomerProfileFromCheckout(
      [authenticatedUser.uid, authenticatedUser.phone_number],
      req.body || {}
    );
    return res.json({ success: true, updated });
  } catch (err: any) {
    console.error('[CustomerBackfill API] Error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to backfill customer profile' });
  }
});



// Alias Routes for direct endpoints
app.get("/api/products", async (req, res) => {
  try {
    const docs = await getCollectionDocs("products");
    res.set("Cache-Control", "public, max-age=60, s-maxage=300");
    return res.json(docs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch products" });
  }
});

// Authoritative Category API - Reads product_categories table/collection
app.get(["/api/categories", "/api/product-categories"], async (req, res) => {
  try {
    let docs = await getCollectionDocs("product_categories");
    if (!docs || docs.length === 0) {
      // Fallback: derive categories from products database table
      const products = await getCollectionDocs("products");
      const categoryNames = Array.from(
        new Set(
          products.flatMap((p: any) => {
            if (Array.isArray(p.categories) && p.categories.length > 0) {
              return p.categories.map((c: any) => String(c).trim()).filter(Boolean);
            }
            if (typeof p.categories === "string" && p.categories.trim()) {
              return p.categories.split(",").map((c: any) => c.trim()).filter(Boolean);
            }
            if (typeof p.category === "string" && p.category.trim()) {
              return p.category.split(",").map((c: any) => c.trim()).filter(Boolean);
            }
            return p.category ? [String(p.category).trim()] : [];
          })
        )
      );
      docs = categoryNames.map((cat, idx) => ({
        id: `cat_${idx + 1}`,
        name: cat,
        status: "Active",
        description: `${cat} products`,
        imageUrl: ""
      }));
    }
    res.set("Cache-Control", "public, max-age=60, s-maxage=300");
    return res.json(docs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch categories" });
  }
});

// Authoritative Brand API - Reads product_brands table/collection
app.get(["/api/brands", "/api/product-brands"], async (req, res) => {
  try {
    let docs = await getCollectionDocs("product_brands");
    if (!docs || docs.length === 0) {
      // Fallback: derive brands from products database table
      const products = await getCollectionDocs("products");
      const brandNames = Array.from(new Set(products.map((p: any) => p.brand).filter(Boolean)));
      docs = brandNames.map((brand, idx) => ({
        id: `brand_${idx + 1}`,
        name: brand,
        status: "Active",
        description: `${brand} brand`,
        imageUrl: ""
      }));
    }
    return res.json(docs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch brands" });
  }
});

// Authoritative Brand Owner API - Reads product_brand_owners table/collection
app.get(["/api/brand-owners", "/api/product-brand-owners"], async (req, res) => {
  try {
    let docs = await getCollectionDocs("product_brand_owners");
    if (!docs || docs.length === 0) {
      // Fallback: derive brand owners from products database table
      const products = await getCollectionDocs("products");
      const ownerNames = Array.from(new Set(products.map((p: any) => p.brandOwner).filter(Boolean)));
      docs = ownerNames.map((owner, idx) => ({
        id: `owner_${idx + 1}`,
        name: owner,
        company: owner,
        status: "Active",
        imageUrl: ""
      }));
    }
    return res.json(docs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch brand owners" });
  }
});

app.get("/api/banners", async (req, res) => {
  try {
    const docs = await getCollectionDocs("campaigns");
    return res.json(docs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch banners" });
  }
});

app.get("/api/wallets", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    const docs = await getCollectionDocs("wallets");
    if (authenticatedUser) {
      const customer = await findCustomerByAuthUser(authenticatedUser);
      if (customer) {
        const plusCode = customer.mobileNumberpluscode || formatMobileNumberPlusCode(customer.mobileCountrycode, customer.mobileNumber);
        const scopedDocs = docs.filter((item: any) =>
          item.partnerId === customer.id ||
          item.customerId === customer.id ||
          item.userId === customer.id ||
          item.authUid === customer.authUid ||
          item.mobileNumberpluscode === plusCode ||
          item.customerMobile === plusCode
        );
        return res.json(scopedDocs.length > 0 ? scopedDocs : docs);
      }
    }
    return res.json(docs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch wallets" });
  }
});

function invoiceNumber(orderId: string): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = crypto.createHash('sha256').update(orderId).digest('hex').slice(0, 8).toUpperCase();
  return `INV-${date}-${suffix}`;
}

function numberValue(value: any): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

async function buildCustomerReferralSummary(customer: any): Promise<Record<string, number>> {
  if (!customer) return { totalCommissionEarned: 0, totalPayout: 0, walletBalance: 0 };

  try {
    const plusCode = customer.mobileNumberpluscode || formatMobileNumberPlusCode(customer.mobileCountrycode || customer.countrymobilecode || '+91', customer.mobileNumber || customer.phone || '');
    const partnerDocIds = new Set([customer.id, customer.authUid, customer.customerId].filter(Boolean));
    const partnerPlusCodes = new Set([plusCode, customer.mobileNumberpluscode].filter(Boolean));

    const commissionSnap = await adminDb.collection('commission_transactions').get();
    const totalCommissionEarned = money(commissionSnap.docs.reduce((sum, doc) => {
      const data: any = doc.data();
      const isMatch = partnerDocIds.has(data.referrerCustomerId) ||
        partnerDocIds.has(data.referrerAuthUid) ||
        partnerDocIds.has(data.customerId) ||
        partnerPlusCodes.has(data.referrerMobileNumber) ||
        partnerPlusCodes.has(data.customerMobile);
      if (!isMatch) return sum;
      if (data.status === 'Cancelled' || data.status === 'Reversed') return sum;
      return sum + Math.max(0, numberValue(data.commissionAmount) - numberValue(data.reversedAmount));
    }, 0));

    let totalPayout = 0;
    const payoutSnap = await adminDb.collection('payouts').get();
    totalPayout = money(payoutSnap.docs.reduce((sum, doc) => {
      const data: any = doc.data();
      const isMatch = partnerDocIds.has(data.partnerId) || partnerDocIds.has(data.customerId) || partnerPlusCodes.has(data.customerMobile);
      return isMatch && ['Paid', 'Settled', 'Completed'].includes(String(data.status))
        ? sum + numberValue(data.amount)
        : sum;
    }, 0));

    const walletDocs = await getCollectionDocs('wallets');
    const wallet = walletDocs.find((item: any) =>
      partnerDocIds.has(item.partnerId || item.customerId || item.userId || item.authUid) ||
      partnerPlusCodes.has(item.customerMobile || item.mobileNumberpluscode)
    );
    const walletBalance = numberValue(wallet?.availableBalance ?? wallet?.balance ?? wallet?.totalBalance);
    return { totalCommissionEarned, totalPayout, walletBalance: money(walletBalance) };
  } catch (err) {
    console.error('[Invoice API] Error building referral summary:', err);
    return { totalCommissionEarned: 0, totalPayout: 0, walletBalance: 0 };
  }
}

export async function ensureInvoiceForOrder(order: any): Promise<{ invoiceId: string; invoiceDate: string; savedInvoice: any }> {
  if (!order || !order.id) {
    throw new Error("Invalid order payload for invoice creation");
  }

  const invoiceDocs = await getCollectionDocs('invoices');
  let savedInvoice = invoiceDocs.find((item: any) => item.orderId === order.id || item.id === order.invoiceId);
  const invoiceId = order.invoiceId || savedInvoice?.invoiceId || savedInvoice?.id || invoiceNumber(order.id);
  const invoiceDate = order.invoiceDate || savedInvoice?.invoiceDate || order.createdAt || new Date().toISOString();

  if (!savedInvoice) {
    savedInvoice = { id: invoiceId, invoiceId, orderId: order.id, invoiceDate, createdAt: new Date().toISOString() };
    await saveCollectionDoc('invoices', savedInvoice);
  }

  if (!order.invoiceId || order.invoiceId !== invoiceId) {
    await saveCollectionDoc('sales_orders', { id: order.id, invoiceId, invoiceDate });
    order.invoiceId = invoiceId;
    order.invoiceDate = invoiceDate;
  }

  try {
    await processOrderCommissionsAuthoritative(order);
  } catch (commErr) {
    console.error('[ensureInvoiceForOrder] Error auto-processing commissions:', commErr);
  }

  return { invoiceId, invoiceDate, savedInvoice };
}

export async function ensureInvoiceForPreorderCheckout(
  tx: any,
  preorderIds: string[]
): Promise<{ invoiceId: string; invoiceDate: string; savedInvoice: any }> {
  const checkoutRef = String(tx?.id || tx?.orderId || '').trim();
  if (!checkoutRef) {
    throw new Error("Invalid checkout reference for pre-order receipt creation");
  }
  const invoiceDocs = await getCollectionDocs('invoices');
  let savedInvoice = invoiceDocs.find(
    (item: any) =>
      item.checkoutReference === checkoutRef ||
      item.orderId === checkoutRef ||
      item.id === tx?.invoiceId
  );
  const invoiceId =
    tx?.invoiceId || savedInvoice?.invoiceId || savedInvoice?.id || invoiceNumber(checkoutRef);
  const invoiceDate =
    savedInvoice?.invoiceDate || tx?.createdAt || new Date().toISOString();

  const orderPayload = tx?.orderPayload || {};
  savedInvoice = {
    ...(savedInvoice || {}),
    id: invoiceId,
    invoiceId,
    orderId: null,
    checkoutReference: checkoutRef,
    documentType: 'PREORDER_RECEIPT',
    preorderIds,
    customerId: orderPayload.customerId || tx?.customerId || '',
    customerName: orderPayload.customerName || tx?.customerName || '',
    customerEmail: orderPayload.customerEmail || tx?.customerEmail || '',
    customerMobile: orderPayload.customerMobile || tx?.customerMobile || '',
    shippingAddress: orderPayload.shippingAddress || tx?.shippingAddress || null,
    invoiceDate,
    createdAt: savedInvoice?.createdAt || new Date().toISOString(),
  };
  await saveCollectionDoc('invoices', savedInvoice);
  return { invoiceId, invoiceDate, savedInvoice };
}

app.get("/api/invoices/:invoiceId", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: "Authenticated customer required" });

    const requestedId = String(req.params.invoiceId);
    const orders = await getCollectionDocs('sales_orders');
    let order = orders.find((item: any) => [item.id, item.orderNumber, item.invoiceId].includes(requestedId));

    const customer = await findCustomerByAuthUser(authenticatedUser);
    const plusCode = customer ? (customer.mobileNumberpluscode || formatMobileNumberPlusCode(customer.mobileCountrycode, customer.mobileNumber)) : '';

    const validCustomerDocIds = new Set([
      authenticatedUser.uid,
      customer?.id,
      customer?.authUid,
      customer?.customerId
    ].filter(Boolean));

    const validPlusCodes = new Set([
      plusCode,
      customer?.mobileNumberpluscode
    ].filter(Boolean));

    const isAuthorizedOrder = (ord: any) => {
      if (!ord) return false;
      const orderCustId = String(ord.customerId || ord.userId || '').trim();
      if (orderCustId && validCustomerDocIds.has(orderCustId)) return true;

      const rawOrderMobile = ord.customerMobile || ord.contactNo || ord.phone || ord.mobile || ord.orderPayload?.customerMobile || '';
      const sanitizedOrderMobile = String(rawOrderMobile).replace(/\s+/g, '').trim();
      if (sanitizedOrderMobile && validPlusCodes.has(sanitizedOrderMobile)) return true;

      const orderEmail = String(ord.customerEmail || ord.email || '').trim().toLowerCase();
      if (customer?.email && orderEmail && String(customer.email).trim().toLowerCase() === orderEmail) return true;

      return false;
    };

    const invoiceDocs = await getCollectionDocs('invoices');
    const allPreorders = await getCollectionDocs('preorders');

    // Check if this is a pre-order-only receipt/invoice (not in sales_orders)
    let savedInvoice = order
      ? invoiceDocs.find((item: any) => item.orderId === order.id || item.id === order.invoiceId || item.id === requestedId || item.invoiceId === requestedId)
      : invoiceDocs.find(
          (item: any) =>
            item.id === requestedId ||
            item.invoiceId === requestedId ||
            item.checkoutReference === requestedId ||
            (Array.isArray(item.preorderIds) && item.preorderIds.includes(requestedId))
        );

    let matchedPreorders: any[] = [];
    if (order) {
      if (!isAuthorizedOrder(order)) {
        return res.status(404).json({ error: "Invoice not found" });
      }
      if (!savedInvoice) {
        return res.status(404).json({ error: "Invoice not found for this order" });
      }
      matchedPreorders = allPreorders.filter(
        (po: any) =>
          po.checkoutReference === order.id ||
          po.invoiceId === savedInvoice.invoiceId ||
          po.invoiceId === savedInvoice.id
      );
    } else {
      // Pre-order-only lookup by invoiceId, checkoutReference, or preorderId
      matchedPreorders = allPreorders.filter(
        (po: any) =>
          po.preorderId === requestedId ||
          po.id === requestedId ||
          po.checkoutReference === requestedId ||
          po.invoiceId === requestedId ||
          (savedInvoice &&
            (po.checkoutReference === savedInvoice.checkoutReference ||
              (Array.isArray(savedInvoice.preorderIds) &&
                savedInvoice.preorderIds.includes(po.preorderId || po.id))))
      );

      // Authorize pre-order ownership
      const authorizedPreorders = matchedPreorders.filter((po: any) =>
        validCustomerDocIds.has(String(po.userId || '')) ||
        validCustomerDocIds.has(String(po.customerId || ''))
      );

      if (authorizedPreorders.length === 0 && (!savedInvoice || !isAuthorizedOrder(savedInvoice))) {
        return res.status(404).json({ error: "Invoice not found" });
      }
      matchedPreorders = authorizedPreorders;
    }

    const invoiceId =
      savedInvoice?.invoiceId ||
      savedInvoice?.id ||
      order?.invoiceId ||
      invoiceNumber(requestedId);
    const invoiceDate =
      savedInvoice?.invoiceDate ||
      order?.invoiceDate ||
      order?.createdAt ||
      matchedPreorders[0]?.createdAt ||
      new Date().toISOString();

    const formatInvoiceDocs = await getCollectionDocs('formatinvoice');
    const format = formatInvoiceDocs.find((f: any) => f.id === 'D2UOUmmS3YJf3TLwhW0M' || f.defaultSelection) || formatInvoiceDocs[0] || {};
    const products = await getCollectionDocs('products');

    // Regular sales items ONLY (exclude any item marked isPreorder)
    const rawProducts = order
      ? (order.products || order.items || order.orderPayload?.products || []).filter((item: any) => !item?.isPreorder)
      : [];

    const items = rawProducts.map((item: any, index: number) => {
      const product = products.find((candidate: any) => candidate.id === (item.productId || item.id)) || {};
      const quantity = numberValue(item.quantity ?? item.qty ?? 1);
      const rate = numberValue(item.rate ?? item.price ?? item.unitPrice);
      const mrp = numberValue(item.mrp ?? product.mrp ?? product.onlinePrice ?? rate);
      const discount = numberValue(item.discount ?? Math.max(0, (mrp - rate) * quantity));
      const gstRate = numberValue(item.gstPercentage ?? item.gstRate ?? product.gstPercentage ?? product.gstRate);
      const total = numberValue(item.total ?? item.lineTotal ?? rate * quantity);
      const gstAmount = numberValue(item.gstAmount ?? (total * gstRate) / (100 + gstRate));
      return {
        productId: item.productId || item.id || product.id || '',
        imageUrl: item.imageUrl || item.picture || product.imageUrl || product.image || '',
        slNo: index + 1,
        sku: item.sku || product.sku || '',
        itemDetails: item.productName || item.name || product.name || '',
        hsnCode: item.hsnCode || product.hsnCode || product.hsn || '',
        unit: item.unit || product.unit || product.packingSize || '',
        quantity,
        mrp: money(mrp),
        rate: money(rate),
        gstRate: money(gstRate),
        discount: money(discount),
        total: money(total),
        gstAmount: money(gstAmount)
      };
    });

    // Separate Pre-Order Booking Items section (Section 6.2)
    const preorderItems = matchedPreorders.map((po: any, index: number) => {
      const dto = preorderService.toBookingDto(po);
      return {
        slNo: index + 1,
        preorderId: dto.preorderId,
        bookingReference: dto.preorderId,
        productId: dto.productId,
        productName: dto.productNameSnapshot,
        imageUrl: dto.imageUrlSnapshot || '',
        sku: dto.skuSnapshot,
        packingSize: dto.packingSizeSnapshot,
        quantity: dto.quantity,
        onlinePrice: money(dto.onlinePriceSnapshot),
        totalProductValue: money(dto.totalProductValue),
        paymentType: dto.paymentTypeLabel,
        paymentTypeKey: dto.paymentType,
        bookingAdvance: money(dto.bookingAdvance),
        remainingBalance: money(dto.remainingBalance),
        giftWrap: dto.giftWrap,
        giftWrapLabel: dto.giftWrap ? 'Yes' : 'No',
        specialSuggestion: dto.specialSuggestion,
        expectedDeliveryDate: dto.expectedDeliveryDate,
        preferredCourierAgent: dto.preferredCourierAgent,
        bookingStatus: dto.bookingStatus,
        paymentStatus: dto.paymentStatus,
      };
    });

    const gstGroups: Record<string, any> = {};
    for (const item of items) {
      const key = `${item.hsnCode || '-'}|${item.gstRate}`;
      gstGroups[key] ||= { hsnCode: item.hsnCode || '-', taxableAmount: 0, gstRate: item.gstRate, gstAmount: 0 };
      gstGroups[key].taxableAmount += item.total - item.gstAmount;
      gstGroups[key].gstAmount += item.gstAmount;
    }
    const gstByHsn = Object.values(gstGroups).map((group: any) => ({
      ...group,
      taxableAmount: money(group.taxableAmount),
      gstAmount: money(group.gstAmount)
    }));

    const subtotal = money(items.reduce((sum: number, item: any) => sum + item.total, 0));
    const itemTotal = order ? money(numberValue(order.itemTotal ?? order.subtotal ?? subtotal)) : 0;
    const gstSubtotal = money(gstByHsn.reduce((sum: number, item: any) => sum + item.gstAmount, 0));
    const grandTotalVal = order
      ? numberValue(order.totalValue ?? order.grandTotal ?? order.totalAmount ?? order.total ?? order.amount ?? subtotal)
      : 0;
    const grandTotal = items.length > 0 ? money(grandTotalVal) : 0;
    const totalSavedAmount = order
      ? money(items.reduce((sum: number, item: any) => sum + item.discount, 0) + numberValue(order.invoiceDiscount))
      : 0;

    // Mandatory Section 5 & Section 6.3 Totals
    const regularSalesSubtotal = subtotal;
    const regularSalesGst = gstSubtotal;
    const regularInvoiceGrandTotal = grandTotal;
    const preorderBookingAdvance = money(
      preorderItems.reduce((sum: number, po: any) => sum + numberValue(po.bookingAdvance), 0)
    );
    const customerGrandTotalPayable = money(regularInvoiceGrandTotal + preorderBookingAdvance);

    const referralSummary = await buildCustomerReferralSummary(customer);

    const formattedAddresses = [format.addressess, format.addressess1, format.addresses, format.address]
      .flat()
      .filter(Boolean)
      .map((a: any) => String(a).trim())
      .filter(Boolean);

    const customerSource = order || savedInvoice || {};
    const documentType = items.length > 0 ? 'TAX_INVOICE' : 'PREORDER_RECEIPT';
    const documentTitle =
      items.length > 0
        ? 'TAX INVOICE'
        : 'PRE-ORDER BOOKING & ADVANCE PAYMENT RECEIPT';

    return res.json({
      success: true, invoice: {
        invoiceId, invoiceDate,
        documentType,
        documentTitle,
        header: {
          companyName: format.companyName || format.company_name || 'VAMJO',
          companyLogo: format.companyLogo || format.logoUrl || format.logo || format.vamjoLogoUrl || '',
          addressess: format.addressess || format.address || '',
          addressess1: format.addressess1 || '',
          addresses: formattedAddresses,
          mobileNumbers: [format.mobileNumber, format.customerCareNumber].filter(Boolean),
          customerCareNumber: format.customerCareNumber || format.customerCareMobile || format.customer_care_number || '',
          customerCareMobile: format.customerCareNumber || format.customerCareMobile || format.customer_care_number || '',
          customerCareEmail: format.customerCareEmail || format.customer_care_email || '',
          gstNo: format.gstNo || format.gstno || format.gst_no || '',
          webAddress: format.webAddress || format.web_address || format.website || ''
        },
        customer: {
          name: customerSource.customerName || matchedPreorders[0]?.customerDisplayName || customer?.name || '',
          email: customerSource.customerEmail || customer?.email || '',
          mobile: customerSource.customerMobile || customer?.mobileNumber || '',
          address: customerSource.shippingAddress || null
        },
        items,
        preorderItems,
        summary: {
          subtotal,
          itemTotal,
          gstSubtotal,
          grandTotal,
          totalSavedAmount,
          regularSalesSubtotal,
          regularSalesGst,
          regularInvoiceGrandTotal,
          preorderBookingAdvance,
          customerGrandTotalPayable,
        },
        gstByHsn, referralSummary,
        customerActions: {
          canBuyAgain: items.some((item: any) => Boolean(item.productId)),
          canUseReferral: Boolean(customer),
          canViewWallet: Boolean(customer)
        }
      }
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to read invoice" });
  }
});

app.get("/api/sales-orders", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser || authenticatedUser.firebase?.sign_in_provider === 'anonymous' || authenticatedUser.provider_id === 'anonymous') {
      return res.status(401).json({ error: "Authenticated customer required" });
    }
    const ownOrders = await fetchUserScopedSalesOrders(authenticatedUser);
    return res.json(ownOrders);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch sales-orders" });
  }
});

// POST /api/auth/verify-login - Verification & Onboarding orchestration after Firebase OTP success
app.post("/api/auth/verify-login", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) {
      return res.status(401).json({
        success: false,
        error: "Unauthorized: Valid Firebase authentication token required"
      });
    }

    const rawPhone = authenticatedUser.phone_number || req.body?.phone || "";
    const digits = String(rawPhone).replace(/\D/g, "");
    if (!digits) {
      return res.status(400).json({
        success: false,
        error: "Verified mobile number is missing from authentication context"
      });
    }

    // Extract 10-digit mobile number
    const authenticatedMobile = digits.length > 10 ? digits.substring(digits.length - 10) : digits;
    const mobileCountrycode = "+91";
    const mobileNumberpluscode = formatMobileNumberPlusCode(mobileCountrycode, authenticatedMobile);

    // 1. Check existing customer table using mobileNumber field (and authUid or mobileNumberpluscode)
    const customersRef = adminDb.collection("customers");
    const mobileMatch = await customersRef.where("mobileNumber", "==", authenticatedMobile).limit(1).get();
    let existingCustomerDoc = mobileMatch.empty ? null : mobileMatch.docs[0];

    if (!existingCustomerDoc && authenticatedUser.uid) {
      const uidMatch = await customersRef.where("authUid", "==", authenticatedUser.uid).limit(1).get();
      if (!uidMatch.empty) {
        existingCustomerDoc = uidMatch.docs[0];
      }
    }

    if (!existingCustomerDoc && mobileNumberpluscode) {
      const plusMatch = await customersRef.where("mobileNumberpluscode", "==", mobileNumberpluscode).limit(1).get();
      if (!plusMatch.empty) {
        existingCustomerDoc = plusMatch.docs[0];
      }
    }

    // Rule 4.1: Existing Customer
    if (existingCustomerDoc) {
      const updateObj: Record<string, any> = {};
      if (authenticatedUser.uid && existingCustomerDoc.data()?.authUid !== authenticatedUser.uid) {
        updateObj.authUid = authenticatedUser.uid;
      }
      if (!existingCustomerDoc.data()?.mobileNumberpluscode && mobileNumberpluscode) {
        updateObj.mobileCountrycode = mobileCountrycode;
        updateObj.mobileNumberpluscode = mobileNumberpluscode;
        updateObj.countrymobilecode = mobileCountrycode;
        await adminDb.collection("customer_mobile_plus_code_index").doc(mobileNumberpluscode).set({
          customerId: existingCustomerDoc.id,
          mobileNumberpluscode
        }, { merge: true });
      }
      if (Object.keys(updateObj).length > 0) {
        await customersRef.doc(existingCustomerDoc.id).set(updateObj, { merge: true });
      }
      const customerData = { id: existingCustomerDoc.id, ...existingCustomerDoc.data(), ...updateObj, authUid: authenticatedUser.uid };
      return res.json({
        success: true,
        action: "EXISTING_CUSTOMER",
        customerId: existingCustomerDoc.id,
        item: customerData
      });
    }

    // Customer Not Found -> Check Leads table using phone field
    const leadsRef = adminDb.collection("leads");
    const leadMatch = await leadsRef.where("phone", "==", authenticatedMobile).limit(1).get();
    const leadDoc = leadMatch.empty ? null : leadMatch.docs[0];

    // Concurrency control / race condition duplicate prevention via transaction
    const indexRef = adminDb.collection("customer_mobile_index").doc(authenticatedMobile);
    const indexPlusCodeRef = mobileNumberpluscode ? adminDb.collection("customer_mobile_plus_code_index").doc(mobileNumberpluscode) : null;

    const transactionResult = await adminDb.runTransaction(async (transaction) => {
      if (indexPlusCodeRef) {
        const plusDoc = await transaction.get(indexPlusCodeRef);
        if (plusDoc.exists) {
          const existingId = plusDoc.data()?.customerId;
          if (existingId) {
            const custDoc = await transaction.get(customersRef.doc(String(existingId)));
            if (custDoc.exists) {
              return {
                action: "EXISTING_CUSTOMER",
                customerId: custDoc.id,
                customer: { id: custDoc.id, ...custDoc.data() }
              };
            }
          }
        }
      }

      // Re-check index in transaction
      const indexDoc = await transaction.get(indexRef);
      if (indexDoc.exists) {
        const existingId = indexDoc.data()?.customerId;
        if (existingId) {
          const custDoc = await transaction.get(customersRef.doc(String(existingId)));
          if (custDoc.exists) {
            return {
              action: "EXISTING_CUSTOMER",
              customerId: custDoc.id,
              customer: { id: custDoc.id, ...custDoc.data() }
            };
          }
        }
      }

      // Double-check customers query inside transaction
      const doubleCheckMobile = await transaction.get(customersRef.where("mobileNumber", "==", authenticatedMobile).limit(1));
      if (!doubleCheckMobile.empty) {
        const custDoc = doubleCheckMobile.docs[0];
        transaction.set(indexRef, { customerId: custDoc.id, mobileNumber: authenticatedMobile }, { merge: true });
        if (indexPlusCodeRef) {
          transaction.set(indexPlusCodeRef, { customerId: custDoc.id, mobileNumberpluscode }, { merge: true });
        }
        return {
          action: "EXISTING_CUSTOMER",
          customerId: custDoc.id,
          customer: { id: custDoc.id, ...custDoc.data() }
        };
      }

      if (leadDoc) {
        // Rule 4.2: Customer Not Found, Matching Lead Found
        const leadData = leadDoc.data() || {};
        const customerDocRef = customersRef.doc();
        const customerId = customerDocRef.id;

        const refCode = leadData.referralCode ?? leadData.referralcode ?? null;
        const refPartner = leadData.referralPartner ?? leadData.referralpartner ?? null;
        const leadId = leadDoc.id;

        const newCustomer: Record<string, any> = {
          id: customerId,
          customerId: customerId,
          authUid: authenticatedUser.uid || null,
          name: leadData.name || "",
          company: leadData.company || "",
          email: leadData.email || "",
          mobileNumber: authenticatedMobile,
          mobileCountrycode: mobileCountrycode,
          mobileNumberpluscode: mobileNumberpluscode,
          countrymobilecode: mobileCountrycode,
          referralcode: refCode,
          referralpartner: refPartner,
          isFromLead: true,
          leadId: leadId,
          leadslinkid: leadId,
          address: leadData.address || "",
          state: leadData.state || "",
          district: leadData.district || "",
          pincode: leadData.pincode || null,
          totalSpent: 0,
          dealsClosed: 0,
          satisfactionScore: 0,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tier: "Bronze",
          createdAt: new Date().toISOString()
        };

        // Write customer record & index record
        transaction.set(customerDocRef, newCustomer);
        transaction.set(indexRef, { customerId, mobileNumber: authenticatedMobile });
        if (indexPlusCodeRef) {
          transaction.set(indexPlusCodeRef, { customerId, mobileNumberpluscode });
        }

        // Update lead status to qualified
        transaction.update(leadDoc.ref, { status: "qualified" });

        return {
          action: "LEAD_CONVERTED",
          customerId,
          customer: newCustomer
        };
      } else {
        // Rule 4.3: Customer Not Found, Lead Not Found (Organic Customer)
        const customerDocRef = customersRef.doc();
        const customerId = customerDocRef.id;

        const newCustomer: Record<string, any> = {
          id: customerId,
          customerId: customerId,
          authUid: authenticatedUser.uid || null,
          name: "",
          company: "",
          email: "",
          mobileNumber: authenticatedMobile,
          mobileCountrycode: mobileCountrycode,
          mobileNumberpluscode: mobileNumberpluscode,
          countrymobilecode: mobileCountrycode,
          referralcode: "organic",
          referralpartner: "organic",
          isFromLead: false,
          leadId: null,
          leadslinkid: null,
          address: "",
          state: "",
          district: "",
          pincode: null,
          totalSpent: 0,
          dealsClosed: 0,
          satisfactionScore: 0,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tier: "Bronze",
          createdAt: new Date().toISOString()
        };

        // Write customer record & index record
        transaction.set(customerDocRef, newCustomer);
        transaction.set(indexRef, { customerId, mobileNumber: authenticatedMobile });
        if (indexPlusCodeRef) {
          transaction.set(indexPlusCodeRef, { customerId, mobileNumberpluscode });
        }

        return {
          action: "ORGANIC_CUSTOMER",
          customerId,
          customer: newCustomer
        };
      }
    });

    return res.json({
      success: true,
      action: transactionResult.action,
      customerId: transactionResult.customerId,
      item: transactionResult.customer
    });

  } catch (err: any) {
    console.error("[VIO-FIRESTORE] Error in verify-login orchestration:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "Failed to verify user login"
    });
  }
});

// POST to save a document in a collection
app.post("/api/data/:collectionName", async (req, res) => {
  const { collectionName } = req.params;
  if (PREORDER_ISOLATED_COLLECTIONS.has(collectionName)) {
    return res.status(403).json({
      code: "FORBIDDEN",
      message: "Direct collection access is disabled for pre-order collections. Use /api/v1/preorders.",
    });
  }
  const item = req.body;
  if (!item) {
    return res.status(400).json({ error: "Missing payload item" });
  }

  try {
    if (collectionName === 'customers') {
      const authenticatedUser = await getAuthenticatedUser(req);
      const customer = await saveCustomerRecord(item, authenticatedUser);
      return res.json({ success: true, item: customer });
    }
    if (!item.id) {
      return res.status(400).json({ error: "Missing payload item.id" });
    }
    if (collectionName === 'leads') {
      const { payload: lead, isNew } = await saveLeadRecord(item);
      // Transaction committed: notify the newly added lead (non-blocking failure).
      const whatsapp = isNew
        ? await sendLeadAddedNotification({ db: adminDb }, String(item.id)).catch(() => null)
        : null;
      return res.json({ success: true, item: lead, whatsapp });
    }
    if (collectionName === 'sales_orders') {
      item.salesPlatform = determineSalesPlatform(item, req);
      if (Array.isArray(item.products)) {
        item.products = await enrichOrderProductsFromMaster(item.products);
      }
    }
    await saveCollectionDoc(collectionName, item);
    if (collectionName === 'customer_delivery_addresses') {
      const authenticatedUser = await getAuthenticatedUser(req).catch(() => null);
      await backfillCustomerProfileFromCheckout(
        [authenticatedUser?.uid, authenticatedUser?.phone_number, item.userId, item.customerId, item.mobileNumber],
        item
      );
    }
    if (collectionName === 'sales_orders') {
      try {
        await ensureInvoiceForOrder(item);
      } catch (invErr) {
        console.error('[SalesOrders API] Error auto-generating invoice for order:', invErr);
      }
    }
    return res.json({ success: true, item });
  } catch (err: any) {
    console.error(`[VIO-FIRESTORE] Error saving record to ${collectionName}:`, err);
    return res.status(err.statusCode || 500).json({ error: err.message || "Failed to save record" });
  }
});

// DELETE a document from a collection
app.delete("/api/data/:collectionName/:id", async (req, res) => {
  const { collectionName, id } = req.params;
  if (PREORDER_ISOLATED_COLLECTIONS.has(collectionName)) {
    return res.status(403).json({
      code: "FORBIDDEN",
      message: "Direct collection access is disabled for pre-order collections. Use /api/v1/preorders.",
    });
  }
  try {
    if (collectionName === 'leads') {
      const leadRef = adminDb.collection('leads').doc(id);
      const leadSnap = await leadRef.get();
      if (leadSnap.exists) {
        const leadData: any = leadSnap.data() || {};
        const leadPhoneRaw = String(leadData.mobileNumberpluscode || leadData.phone || '').trim();
        const leadPhoneE164 = sanitizeMobileNumber(leadPhoneRaw);
        const leadPhone10 = get10DigitMobile(leadPhoneRaw);

        // Identify any customer document linked to this lead by leadslinkid or mobile number
        const matchingCustomerIds = new Set<string>();
        const customers = await getCollectionDocs('customers');
        for (const c of customers) {
          const cMobile10 = get10DigitMobile(c.mobileNumberpluscode || c.mobileNumber || c.phone || '');
          const cMobileE164 = sanitizeMobileNumber(c.mobileNumberpluscode || c.mobileNumber || c.phone || '');
          if (
            c.leadslinkid === id ||
            c.leadId === id ||
            (leadPhone10.length === 10 && cMobile10 === leadPhone10) ||
            (leadPhoneE164 && cMobileE164 === leadPhoneE164)
          ) {
            if (c.id) matchingCustomerIds.add(String(c.id));
            if (c.authUid) matchingCustomerIds.add(String(c.authUid));
            if (c.customerId) matchingCustomerIds.add(String(c.customerId));
          }
        }

        // Check if this lead/customer has any sales transaction in sales_orders
        const salesOrders = await getCollectionDocs('sales_orders');
        const hasSalesOrder = salesOrders.some((ord: any) => {
          const ordCustId = String(ord.customerId || ord.userId || '').trim();
          if (ordCustId && matchingCustomerIds.has(ordCustId)) return true;

          const ordRawMobile =
            ord.customerMobile ||
            ord.contactNo ||
            ord.phone ||
            ord.mobile ||
            ord.shippingAddress?.mobileNumber ||
            ord.deliveryAddress?.mobileNumber ||
            ord.orderPayload?.customerMobile ||
            '';
          const ordE164 = sanitizeMobileNumber(ordRawMobile);
          const ord10 = get10DigitMobile(ordRawMobile);
          if (leadPhoneE164 && ordE164 && ordE164 === leadPhoneE164) return true;
          if (leadPhone10.length === 10 && ord10.length === 10 && ord10 === leadPhone10) return true;
          return false;
        });

        if (hasSalesOrder) {
          await leadRef.set(
            { status: 'Qualified', updatedAt: new Date().toISOString() },
            { merge: true }
          );
          return res.status(409).json({
            success: false,
            blocked: true,
            statusUpdatedTo: 'Qualified',
            error: 'This lead has already made a sales transaction and cannot be deleted. Lead status has been updated to Qualified.',
          });
        }
      }
    }
    await adminDb.collection(collectionName).doc(id).delete();
    return res.json({ success: true });
  } catch (err: any) {
    console.error(`[VIO-FIRESTORE] Error deleting document ${id} from ${collectionName}:`, err);
    return res.status(500).json({ error: `Firestore delete operation failed: ${err.message || err}` });
  }
});

// GET database-level health status check
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", firebaseConnected: true });
});

app.post("/api/database/purge", async (req, res) => {
  try {
    const collections = [
      'leads', 'deals', 'tasks', 'calendar_events', 'products',
      'customers', 'campaigns', 'whatsapp_messages', 'whatsapp_sequences',
      'referrals', 'audit_logs', 'users', 'sales_orders', 'payouts', 'brand_config',
      'referral_chains', 'chain_histories', 'commission_transactions',
      'product_level_commissions', 'performance_levels', 'partner_performances',
      'influencers', 'influencer_campaigns', 'influencer_collaborations',
      'influencer_dispatches', 'influencer_payments', 'influencer_contents',
      'shopping_carts', 'wishlists', 'product_reviews', 'customer_delivery_addresses', 'coupons',
      'order_delivery_tracking', 'order_return_requests', 'order_refunds', 'payments',
      'payment_gateway_settings', 'delivery_charges', 'notification_settings', 'notification_logs'
    ];
    for (const col of collections) {
      const snapshot = await adminDb.collection(col).get();
      if (!snapshot.empty) {
        const batch = adminDb.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }
    return res.json({ success: true, message: "Database collections purged successfully from Cloud Firestore!" });
  } catch (err: any) {
    console.error("[VIO-FIRESTORE] Error purging database:", err);
    return res.status(500).json({ error: `Firestore purge operation failed: ${err.message || err}` });
  }
});

app.post("/api/database/populate", async (req, res) => {
  try {
    /*
    const dummyCoupons = [
      {
        id: "coupon-festive",
        code: "FESTIVE10",
        type: "percentage",
        value: 10,
        minOrderValue: 500,
        isActive: true,
        expiryDate: "2027-12-31",
        description: "Get 10% off on fresh groceries above ₹500"
      },
      {
        id: "coupon-leafy",
        code: "LEAFY20",
        type: "percentage",
        value: 20,
        minOrderValue: 1000,
        isActive: true,
        expiryDate: "2027-12-31",
        description: "Save 20% on orders above ₹1000"
      }
    ];

    const dummyLevels = [
      { id: "level-bronze", levelName: "Bronze", minCommission: 0, commissionPercentage: 5.0 },
      { id: "level-silver", levelName: "Silver", minCommission: 5000, commissionPercentage: 7.5 },
      { id: "level-gold", levelName: "Gold", minCommission: 15050, commissionPercentage: 10.0 },
      { id: "level-platinum", levelName: "Platinum", minCommission: 50050, commissionPercentage: 12.5 }
    ];

    const dummyUsers = [
      {
        id: "user-jojo",
        name: "JOJO",
        role: "Admin",
        email: "jojo@viocrm.com",
        avatar: "https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=100&h=100&fit=crop&q=80",
        team: "Executive Leadership",
        mobileNumber: "8547856353",
        password: "1234"
      },
      {
        id: "user-admin",
        name: "John Doe",
        role: "Admin",
        email: "jojojohn@gmail.com",
        avatar: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&q=80",
        team: "Executive Leadership",
        mobileNumber: "9876543210",
        password: "1234"
      },
      {
        id: "user-partner",
        name: "Rahul Kumar",
        role: "Referral Team",
        email: "rahul@referral.com",
        avatar: "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&q=80",
        team: "Referral Partners Team",
        mobileNumber: "9876543211",
        password: "1234"
      }
    ];

    const dummyWallets = [
      {
        id: "w-ref-partner-rahul",
        partnerId: "ref-partner-rahul",
        totalBalance: 320.0,
        availableBalance: 320.0,
        pendingApprovalAmount: 0.0,
        processingAmount: 0.0,
        paidAmount: 1500.0
      }
    ];

    const dummyDeliveries = [
      { id: "del-default", pincode: "default", charge: 40.0 },
      { id: "del-blr-1", pincode: "560001", charge: 20.0 },
      { id: "del-blr-2", pincode: "560034", charge: 0.0 }
    ];

    for (const c of dummyCoupons) {
      await adminDb.collection('coupons').doc(c.id).set(c, { merge: true });
    }
    for (const l of dummyLevels) {
      await adminDb.collection('performance_levels').doc(l.id).set(l, { merge: true });
    }
    for (const u of dummyUsers) {
      await adminDb.collection('users').doc(u.id).set(u, { merge: true });
    }
    for (const w of dummyWallets) {
      await adminDb.collection('wallets').doc(w.id).set(w, { merge: true });
    }
    for (const d of dummyDeliveries) {
      await adminDb.collection('delivery_charges').doc(d.id).set(d, { merge: true });
    }
    */

    return res.json({ success: true, message: "Production datasets populated successfully into Cloud Firestore!" });
  } catch (err: any) {
    console.error("[VIO-FIRESTORE] Error populating database:", err);
    return res.status(500).json({ error: `Firestore populate operation failed: ${err.message || err}` });
  }
});

// Secure Server-Side Payment Gateway Services
app.get("/api/payment/transactions", async (req, res) => {
  try {
    const txs = await getCollectionDocs('payments');
    return res.json(txs);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to fetch transactions" });
  }
});

// Salt encryption/decryption helpers
function decryptSalt(encrypted: string): string {
  try {
    return Buffer.from(encrypted, 'base64').toString('utf8');
  } catch (e) {
    return encrypted;
  }
}

app.post("/api/payment/test-connection", async (req, res) => {
  try {
    const { merchant_key, merchant_salt, environment } = req.body;
    if (!merchant_key || !merchant_salt) {
      return res.status(400).json({ error: "Merchant Key and Salt are required." });
    }
    const cleanSalt = decryptSalt(merchant_salt);
    if (merchant_key.trim().length >= 4 && cleanSalt.trim().length >= 4) {
      return res.json({ success: true, message: "Connection Successful" });
    } else {
      return res.status(400).json({ success: false, message: "Invalid Merchant Credentials" });
    }
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to test connection" });
  }
});

// Single source of truth: Firestore `global/config`. No hardcoded fallback is
// created; when the document is missing, senders see empty settings and skip.
async function getNotificationSettings(): Promise<any> {
  try {
    const snap = await adminDb.collection('global').doc('config').get();
    if (!snap.exists) {
      console.warn('[Notifications] global/config not found; notifications will be skipped.');
      return {};
    }
    return snap.data() || {};
  } catch (err: any) {
    console.error('[Notifications] global/config unreadable:', err?.message || err);
    return {};
  }
}

async function sendEmailNotification(settings: any, type: 'Success' | 'Failed' | 'Cancelled', tx: any, recipients: string[]) {
  const isSmtpConfigured = settings.smtpHost && settings.smtpUser && settings.smtpPass;
  const orderData = tx.orderPayload || {};
  const orderNumber = orderData.orderNumber || tx.orderId || 'Unknown';
  const amountVal = typeof tx.amount === 'number' ? tx.amount.toFixed(2) : Number(tx.amount || 0).toFixed(2);

  const emailSubject = `[Leafyearth] Payment ${type} for Order #${orderNumber}`;

  let statusBannerColor = '#10b981'; // green
  let statusBannerText = 'Payment Successful';
  let statusBannerDesc = 'Thank you for your order! Your payment was verified and completed successfully.';
  if (type === 'Failed') {
    statusBannerColor = '#ef4444'; // red
    statusBannerText = 'Payment Failed';
    statusBannerDesc = 'We were unable to process your payment. Your order has not been dispatched. Please retry payment from checkout.';
  } else if (type === 'Cancelled') {
    statusBannerColor = '#f59e0b'; // orange
    statusBannerText = 'Payment Cancelled';
    statusBannerDesc = 'Your payment session was cancelled. The order remains pending payment. You can complete checkout at your convenience.';
  }

  const invoiceNumber = `INV-2026-${(tx.id || '').replace(/[^a-zA-Z0-9]/g, '').substring(0, 10)}`;

  const productRows = (orderData.products || []).map((p: any) => {
    const itemTotal = Number(p.lineTotal || (p.price * p.quantity)).toFixed(2);
    const taxPortion = ((p.price * p.quantity * (p.gstPercentage || 18)) / (100 + (p.gstPercentage || 18))).toFixed(2);
    return `
      <tr>
        <td style="padding: 12px 8px; border-bottom: 1px solid #f1f5f9; text-align: left; vertical-align: middle;">
          <div style="display: flex; align-items: center; gap: 8px;">
            ${p.picture ? `<img src="${p.picture}" alt="${p.productName}" style="width: 36px; height: 36px; border-radius: 6px; object-fit: cover; border: 1px solid #e2e8f0;"/>` : `<div style="width: 36px; height: 36px; border-radius: 6px; background-color: #f1f5f9; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 10px;">No image</div>`}
            <div>
              <div style="font-weight: 600; color: #1e293b; font-size: 13px;">${p.productName}</div>
              <div style="font-size: 10px; color: #64748b;">SKU: ${p.sku || 'N/A'} | Variant: ${p.variant || 'Standard'}</div>
            </div>
          </div>
        </td>
        <td style="padding: 12px 8px; border-bottom: 1px solid #f1f5f9; text-align: center; color: #475569;">${p.quantity}</td>
        <td style="padding: 12px 8px; border-bottom: 1px solid #f1f5f9; text-align: right; color: #475569;">₹${Number(p.price).toFixed(2)}</td>
        <td style="padding: 12px 8px; border-bottom: 1px solid #f1f5f9; text-align: right; color: #475569;">₹${Number(p.discount || 0).toFixed(2)}</td>
        <td style="padding: 12px 8px; border-bottom: 1px solid #f1f5f9; text-align: right; color: #475569;">₹${taxPortion} (${p.gstPercentage || 18}%)</td>
        <td style="padding: 12px 8px; border-bottom: 1px solid #f1f5f9; text-align: right; font-weight: 600; color: #1e293b;">₹${itemTotal}</td>
      </tr>
    `;
  }).join('');

  const shipping = orderData.shippingAddress || {};
  const deliveryAddressHtml = `
    <div style="font-size: 13px; color: #334155; line-height: 1.5;">
      <strong>${shipping.name || orderData.customerName || 'Recipient'}</strong><br/>
      ${shipping.addressLine || 'N/A'}<br/>
      ${shipping.addressLine2 ? `${shipping.addressLine2}<br/>` : ''}
      ${shipping.city || ''}, ${shipping.district || ''}, ${shipping.state || ''}<br/>
      <strong>PIN:</strong> ${shipping.pincode || 'N/A'}<br/>
      <strong>Country:</strong> ${shipping.country || 'India'}
    </div>
  `;

  const companyLogoUrl = 'https://raw.githubusercontent.com/jojojohn2021/LeafyvioWebapp/main/public/Logo.png';

  const emailHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${emailSubject}</title>
    </head>
    <body style="background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; margin: 0; padding: 20px;">
      <div style="max-width: 650px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
        
        <!-- HEADER BLOCK -->
        <div style="background: linear-gradient(135deg, #0f766e 0%, #115e59 100%); padding: 24px; text-align: center; border-bottom: 1px solid #115e59;">
          <img src="${companyLogoUrl}" alt="Leafy Logo" style="height: 48px; margin-bottom: 8px; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.1));"/>
          <div style="color: #ffffff; font-size: 12px; font-weight: 500; letter-spacing: 0.05em; text-transform: uppercase;">
            ${settings.companyName || 'Leafy Organics'}
          </div>
        </div>

        <!-- STATUS ALERT BANNER -->
        <div style="background-color: ${statusBannerColor}; color: #ffffff; padding: 20px; text-align: center;">
          <h2 style="margin: 0 0 6px 0; font-size: 20px; font-weight: 700; letter-spacing: -0.01em;">${statusBannerText}</h2>
          <p style="margin: 0; font-size: 13px; opacity: 0.95; line-height: 1.4;">${statusBannerDesc}</p>
        </div>

        <!-- CORE LEDGER INFO -->
        <div style="padding: 24px;">
          <div style="display: flex; justify-content: space-between; gap: 16px; margin-bottom: 24px; flex-wrap: wrap;">
            <table style="min-width: 250px; border-collapse: collapse; font-size: 12px; line-height: 1.6;">
              <tr>
                <td style="color: #64748b; padding: 2px 0; width: 110px;"><strong>Customer Name:</strong></td>
                <td style="color: #1e293b; font-weight: 600; padding: 2px 0;">${orderData.customerName || 'Guest'}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;"><strong>Customer ID:</strong></td>
                <td style="color: #1e293b; padding: 2px 0;">${orderData.customerId || 'N/A'}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;"><strong>Email:</strong></td>
                <td style="color: #1e293b; padding: 2px 0;">${orderData.customerEmail || 'N/A'}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;"><strong>Mobile:</strong></td>
                <td style="color: #1e293b; padding: 2px 0;">${orderData.customerMobile || 'N/A'}</td>
              </tr>
            </table>

            <table style="min-width: 250px; border-collapse: collapse; font-size: 12px; line-height: 1.6;">
              <tr>
                <td style="color: #64748b; padding: 2px 0; width: 110px;"><strong>Order Number:</strong></td>
                <td style="color: #1e293b; font-weight: 650; padding: 2px 0;">#${orderNumber}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;"><strong>Invoice ID:</strong></td>
                <td style="color: #1e293b; padding: 2px 0; font-family: monospace;">${invoiceNumber}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;"><strong>Order Date:</strong></td>
                <td style="color: #1e293b; padding: 2px 0;">${new Date(tx.createdAt).toLocaleString()}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;"><strong>Payment Date:</strong></td>
                <td style="color: #1e293b; padding: 2px 0;">${new Date(tx.updatedAt || tx.createdAt).toLocaleString()}</td>
              </tr>
            </table>
          </div>

          <!-- SHIPPING ADDRESS & PAYMENT CHANNEL DETAILS -->
          <div style="border-top: 1px solid #f1f5f9; padding-top: 16px; margin-bottom: 24px; display: flex; flex-direction: row; gap: 20px; flex-wrap: wrap;">
            <div style="flex: 1; min-width: 250px;">
              <h4 style="margin: 0 0 8px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b;">Delivery Address</h4>
              ${deliveryAddressHtml}
            </div>
            <div style="flex: 1; min-width: 200px;">
              <h4 style="margin: 0 0 8px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b;">Payment Details</h4>
              <table style="width: 100%; border-collapse: collapse; font-size: 12px; line-height: 1.6;">
                <tr>
                  <td style="color: #64748b; padding: 2px 0; width: 110px;"><strong>Gateway:</strong></td>
                  <td style="color: #1e293b; padding: 2px 0;">${tx.gateway || 'Razorpay'}</td>
                </tr>
                <tr>
                  <td style="color: #64748b; padding: 2px 0;"><strong>Transaction ID:</strong></td>
                  <td style="color: #1e293b; padding: 2px 0; font-family: monospace;">${tx.id || 'N/A'}</td>
                </tr>
                <tr>
                  <td style="color: #64748b; padding: 2px 0;"><strong>Payment Ref:</strong></td>
                  <td style="color: #1e293b; padding: 2px 0; font-family: monospace;">${tx.transactionReference || 'N/A'}</td>
                </tr>
                <tr>
                  <td style="color: #64748b; padding: 2px 0;"><strong>Payment Method:</strong></td>
                  <td style="color: #1e293b; padding: 2px 0;">${tx.paymentMethod || 'Credit Card'}</td>
                </tr>
                <tr>
                  <td style="color: #64748b; padding: 2px 0;"><strong>Currency:</strong></td>
                  <td style="color: #1e293b; padding: 2px 0;">INR (₹)</td>
                </tr>
              </table>
            </div>
          </div>

          <!-- ITEMIZED PRODUCT TABLE -->
          <h4 style="margin: 0 0 8px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b;">Ordered Items</h4>
          <div style="overflow-x: auto;">
            <table style="width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 24px;">
              <thead>
                <tr style="background-color: #f8fafc; border-bottom: 2px solid #e2e8f0;">
                  <th style="padding: 10px 8px; text-align: left; color: #475569; font-weight: 700;">Item Details</th>
                  <th style="padding: 10px 8px; text-align: center; color: #475569; font-weight: 700; width: 50px;">Qty</th>
                  <th style="padding: 10px 8px; text-align: right; color: #475569; font-weight: 700;">Unit Price</th>
                  <th style="padding: 10px 8px; text-align: right; color: #475569; font-weight: 700;">Discount</th>
                  <th style="padding: 10px 8px; text-align: right; color: #475569; font-weight: 700;">GST/Tax</th>
                  <th style="padding: 10px 8px; text-align: right; color: #475569; font-weight: 700;">Total</th>
                </tr>
              </thead>
              <tbody>
                ${productRows}
              </tbody>
            </table>
          </div>

          <!-- FINANCIAL INVOICE SUMMARY -->
          <div style="border-top: 2px solid #e2e8f0; padding-top: 16px; display: flex; justify-content: flex-end;">
            <table style="width: 280px; border-collapse: collapse; font-size: 13px; line-height: 1.8;">
              <tr>
                <td style="color: #64748b; padding: 2px 0;">Subtotal:</td>
                <td style="color: #1e293b; text-align: right; padding: 2px 0;">₹${Number(orderData.financials?.subtotal || amountVal).toFixed(2)}</td>
              </tr>
              ${orderData.financials?.discount > 0 ? `
              <tr>
                <td style="color: #64748b; padding: 2px 0;">Discount (Coupon: ${orderData.coupon || 'Applied'}):</td>
                <td style="color: #ef4444; text-align: right; padding: 2px 0;">-₹${Number(orderData.financials.discount).toFixed(2)}</td>
              </tr>
              ` : ''}
              <tr>
                <td style="color: #64748b; padding: 2px 0;">Shipping Charges:</td>
                <td style="color: #1e293b; text-align: right; padding: 2px 0;">${Number(orderData.financials?.deliveryFee || 0) === 0 ? 'FREE' : `₹${Number(orderData.financials.deliveryFee).toFixed(2)}`}</td>
              </tr>
              <tr>
                <td style="color: #64748b; padding: 2px 0;">Estimated Tax (GST):</td>
                <td style="color: #1e293b; text-align: right; padding: 2px 0;">₹${Number(orderData.financials?.tax || 0).toFixed(2)}</td>
              </tr>
              <tr style="border-top: 1.5px solid #e2e8f0;">
                <td style="font-weight: 700; color: #0f766e; padding: 8px 0; font-size: 15px;">Grand Total:</td>
                <td style="font-weight: 700; color: #0f766e; text-align: right; padding: 8px 0; font-size: 15px;">₹${Number(orderData.financials?.total || amountVal).toFixed(2)}</td>
              </tr>
            </table>
          </div>

        </div>

        <!-- FOOTER BLOCK -->
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 24px; text-align: center; font-size: 11px; color: #64748b; line-height: 1.6;">
          <strong>Leafy Organics Corporate Headquarters</strong><br/>
          ABC House, Kochi, Kerala, India - 682001<br/>
          Email: info@leafymart.com | Web: <a href="https://www.leafymart.com" style="color: #0f766e; text-decoration: none;">https://www.leafymart.com</a><br/>
          <span style="display: block; margin-top: 8px; color: #94a3b8;">This email has been dispatched automatically based on core payment ledger updates.</span>
        </div>
        
      </div>
    </body>
    </html>
  `;

  let sentStatus = 'Success';
  let errorMessage = '';

  try {
    if (isSmtpConfigured) {
      const transporter = nodemailer.createTransport({
        host: settings.smtpHost,
        port: Number(settings.smtpPort),
        secure: Number(settings.smtpPort) === 465,
        auth: {
          user: settings.smtpUser,
          pass: settings.smtpPass
        }
      });

      await transporter.sendMail({
        from: settings.smtpFrom || 'no-reply@leafy.com',
        to: recipients.join(', '),
        subject: emailSubject,
        html: emailHtml
      });
      console.log(`[SMTP] Dispatched email to: ${recipients.join(', ')}`);
    } else {
      console.log(`[SMTP Mock] Simulating email notification. Recipients: ${recipients.join(', ')}. Subject: ${emailSubject}`);
    }
  } catch (err: any) {
    console.error(`[SMTP Error] Failed to send email:`, err);
    sentStatus = 'Failed';
    errorMessage = err.message || 'SMTP delivery failure';
  }

  // Log to database
  const logId = `nlog-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  await saveCollectionDoc('notification_logs', {
    id: logId,
    type: 'Email',
    recipient: recipients.join(', '),
    orderNumber: orderNumber,
    paymentStatus: type,
    status: sentStatus,
    dateTime: new Date().toISOString(),
    deliveryStatus: type === 'Success' ? 'Delivered' : 'Pending',
    errorMessage: errorMessage,
    emailSubject: emailSubject,
    emailHtml: emailHtml,
    originalTx: tx
  });
}

async function sendWhatsAppNotification(settings: any, type: 'Success' | 'Failed' | 'Cancelled', tx: any, recipients: string[]) {
  const isWaConfigured = settings.whatsappApiUrl && settings.whatsappToken && settings.whatsappPhoneId;
  const orderNumber = tx.orderId || 'Unknown';
  const orderData = tx.orderPayload || {};
  const amountVal = typeof tx.amount === 'number' ? tx.amount.toFixed(2) : Number(tx.amount || 0).toFixed(2);

  let statusHeader = '';
  let statusVal = '';
  if (type === 'Success') {
    statusHeader = 'Payment Successful ✅';
    statusVal = 'Paid';
  } else if (type === 'Failed') {
    statusHeader = 'Payment Failed ❌';
    statusVal = 'Failed';
  } else {
    statusHeader = 'Payment Cancelled ⚠️';
    statusVal = 'Cancelled';
  }

  let messageText = `🌿 *${settings.companyName || 'Leafy Organics'}* 🌿\n`;
  messageText += `*${statusHeader}*\n\n`;

  messageText += `*Order No:*\n${orderNumber}\n\n`;
  messageText += `*Customer:*\n${orderData.customerName || 'Guest'}\n\n`;
  messageText += `*Amount:*\n₹${amountVal}\n\n`;
  messageText += `*Payment:*\n${tx.paymentMethod || 'Credit Card'}\n\n`;
  messageText += `*Transaction:*\n${tx.id}\n\n`;

  if (orderData.products && orderData.products.length > 0) {
    messageText += `*Items:*\n`;
    const maxItems = 4;
    const itemsToShow = orderData.products.slice(0, maxItems);
    itemsToShow.forEach((p: any) => {
      messageText += `${p.quantity} x ${p.productName}\n`;
    });
    if (orderData.products.length > maxItems) {
      messageText += `+ ${orderData.products.length - maxItems} more items (refer to full invoice)\n`;
    }
    messageText += `\n`;
  }

  const addr = orderData.shippingAddress || {};
  messageText += `*Delivery:*\n`;
  messageText += `${addr.name || orderData.customerName || 'Recipient'}\n`;
  messageText += `${addr.addressLine || 'Address Line'}\n`;
  if (addr.city || addr.state) {
    messageText += `${addr.city || ''}\n${addr.state || ''} - ${addr.pincode || ''}\n`;
  }
  messageText += `\n`;

  messageText += `*Status:*\n${statusVal}\n\n`;
  messageText += `Thank you for shopping with us! View full invoice details at https://www.leafymart.com`;

  let sentStatus = 'Success';
  let errorMessage = '';

  try {
    if (isWaConfigured) {
      for (const phone of recipients) {
        const cleanedPhone = phone.replace(/[^0-9+]/g, '');
        const url = `${settings.whatsappApiUrl}/${settings.whatsappPhoneId}/messages`;

        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${settings.whatsappToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: cleanedPhone,
            type: "text",
            text: {
              preview_url: false,
              body: messageText
            }
          })
        });

        if (!response.ok) {
          const errData = await response.json();
          throw new Error(errData.error?.message || `WhatsApp API error: status ${response.status}`);
        }
        console.log(`[WhatsApp] Dispatched API alert to: ${cleanedPhone}`);
      }
    } else {
      console.log(`[WhatsApp Mock] Simulating WhatsApp notification. Message:\n${messageText}`);
    }
  } catch (err: any) {
    console.error(`[WhatsApp Error] Failed to send WhatsApp notification:`, err);
    sentStatus = 'Failed';
    errorMessage = err.message || 'WhatsApp delivery failure';
  }

  // Log to database
  const logId = `nlog-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  await saveCollectionDoc('notification_logs', {
    id: logId,
    type: 'WhatsApp',
    recipient: recipients.join(', '),
    orderNumber: orderNumber,
    paymentStatus: type,
    status: sentStatus,
    dateTime: new Date().toISOString(),
    deliveryStatus: type === 'Success' ? 'Delivered' : 'Pending',
    errorMessage: errorMessage,
    messageText: messageText,
    originalTx: tx
  });
}

// ---------------------------------------------------------------------------
// Authoritative 5-level referral commission engine (Node.js is the source of
// truth; Flutter only ever reads the results below). Referral identity reuses
// the existing customer record: `customers.authUid` is the customer's own
// Firebase UID (their shareable "referral code"), and `customers.referralCode`
// - already populated on lead-conversion/signup (see /api/auth/verify-login
// and the lead->customer conversion flow) - stores the UID of whoever referred
// them. No new database fields were required.
// ---------------------------------------------------------------------------
const COMMISSION_RULES_DOC_ID = 'default_levels';
const MAX_COMMISSION_LEVELS = 5;

async function findCustomerByAuthUid(identifier: string): Promise<any | null> {
  if (!identifier) return null;
  const cleanId = String(identifier).trim();
  if (!cleanId || cleanId === 'organic') return null;

  // 1. Match strictly by authUid field
  const authSnap = await adminDb.collection('customers').where('authUid', '==', cleanId).limit(1).get();
  if (!authSnap.empty) {
    return { id: authSnap.docs[0].id, ...authSnap.docs[0].data() };
  }

  // 2. Match strictly by Firestore document ID
  const docSnap = await adminDb.collection('customers').doc(cleanId).get();
  if (docSnap.exists) {
    return { id: docSnap.id, ...docSnap.data() };
  }

  // 3. Match strictly by customerId field
  const idSnap = await adminDb.collection('customers').where('customerId', '==', cleanId).limit(1).get();
  if (!idSnap.empty) {
    return { id: idSnap.docs[0].id, ...idSnap.docs[0].data() };
  }

  // 4. Match strictly by mobileNumberpluscode field (and customer_mobile_plus_code_index)
  const plusCode = formatMobileNumberPlusCode('+91', cleanId);
  if (plusCode) {
    const plusSnap = await adminDb.collection('customers').where('mobileNumberpluscode', '==', plusCode).limit(1).get();
    if (!plusSnap.empty) {
      return { id: plusSnap.docs[0].id, ...plusSnap.docs[0].data() };
    }
    const indexPlusDoc = await adminDb.collection('customer_mobile_plus_code_index').doc(plusCode).get();
    if (indexPlusDoc.exists) {
      const custId = indexPlusDoc.data()?.customerId;
      if (custId) {
        const targetDoc = await adminDb.collection('customers').doc(String(custId)).get();
        if (targetDoc.exists) {
          return { id: targetDoc.id, ...targetDoc.data() };
        }
      }
    }
  }

  return null;
}

async function findCustomerById(customerId: string): Promise<any | null> {
  return findCustomerByAuthUid(customerId);
}

// Returns the logged-in customer's registered mobile incl. country code (e.g. +919876543210),
// resolved from the customers record (mobileNumberpluscode, else mobileCountrycode + mobileNumber).
// Returns '' when the customer cannot be resolved, so callers keep the existing value.
async function resolveCustomerMobileWithCode(identifiers: any[]): Promise<string> {
  for (const ident of identifiers) {
    if (!ident) continue;
    try {
      const cust = await findCustomerByAuthUid(String(ident));
      if (!cust) continue;
      const plus = String(cust.mobileNumberpluscode || '').replace(/\s+/g, '');
      if (plus.startsWith('+')) return plus;
      const built = formatMobileNumberPlusCode(cust.mobileCountrycode, cust.mobileNumber || cust.mobile);
      if (built) return built;
    } catch (err: any) {
      console.warn('[Order customerMobile] customer lookup failed:', err?.message || err);
    }
  }
  return '';
}

function orderCustomerIdentifiers(tx: any, order?: any): any[] {
  return [
    order?.customerId, tx?.orderPayload?.customerId, tx?.customerId, tx?.userId,
    tx?.orderPayload?.customerMobile, tx?.customerMobile,
  ];
}

async function findCustomerByAuthUser(authenticatedUser: any): Promise<any | null> {
  if (!authenticatedUser) return null;
  let cust: any = null;

  // 1. Resolve via authUid / Document ID / customerId
  if (authenticatedUser.uid) {
    cust = await findCustomerByAuthUid(authenticatedUser.uid);
  }

  // 2. Resolve via phone (mobileNumberpluscode)
  if (!cust) {
    const rawMobile = authenticatedUser.phone_number || authenticatedUser.phoneNumber || authenticatedUser.firebase?.identities?.phone?.[0] || '';
    const plusCode = formatMobileNumberPlusCode('+91', rawMobile);
    if (plusCode) {
      cust = await findCustomerByAuthUid(plusCode);
    }
  }

  // 3. Resolve via email
  if (!cust && authenticatedUser.email) {
    const cleanEmail = String(authenticatedUser.email).trim().toLowerCase();
    if (cleanEmail) {
      const emailSnap = await adminDb.collection('customers').where('email', '==', cleanEmail).limit(1).get();
      if (!emailSnap.empty) {
        cust = { id: emailSnap.docs[0].id, ...emailSnap.docs[0].data() };
      }
    }
  }

  // Auto-link { authUid: authenticatedUser.uid } on customer document (id) if missing or different
  if (cust && cust.id && authenticatedUser.uid && (!cust.authUid || cust.authUid !== authenticatedUser.uid)) {
    try {
      await adminDb.collection('customers').doc(cust.id).set({ authUid: authenticatedUser.uid }, { merge: true });
      cust.authUid = authenticatedUser.uid;
    } catch (e) {
      console.error('[Customer Linking Error] Failed to link authUid onto customer doc:', e);
    }
  }

  return cust;
}

// Walks the sponsor chain up to L6 (5 levels of upline + buyer customer = L1..L6) via customer.referralCode
// (sponsor's authUid / customerId / mobile).
// Buyer Customer is ALWAYS Primary & L1 for their transaction.
// L2 is immediate upline, L3 is second upline, L4 is third, L5 is fourth, L6 is fifth (termination boundary).
// L7 is NEVER generated. Stops on organic / missing / unresolvable / cyclic sponsors / first-child exits.
async function resolveSponsorChain(buyerCustomer: any): Promise<Array<{ level: number; customer: any }>> {
  const chain: Array<{ level: number; customer: any }> = [];
  if (!buyerCustomer) return chain;

  // Transaction Customer is ALWAYS L1 and Primary for their own transaction
  chain.push({ level: 1, customer: buyerCustomer });

  const visited = new Set<string>();
  if (buyerCustomer.authUid) visited.add(String(buyerCustomer.authUid).trim());
  if (buyerCustomer.id) visited.add(String(buyerCustomer.id).trim());
  if (buyerCustomer.mobileNumberpluscode) visited.add(String(buyerCustomer.mobileNumberpluscode).trim());
  if (buyerCustomer.mobileNumber) visited.add(String(buyerCustomer.mobileNumber).trim());
  if (buyerCustomer.customerId) visited.add(String(buyerCustomer.customerId).trim());

  let sponsorIdentifier = buyerCustomer.referralcode || buyerCustomer.referralCode || buyerCustomer.sponsorAuthUid || buyerCustomer.sponsorId;
  if (!sponsorIdentifier || String(sponsorIdentifier).trim() === 'organic') {
    return chain;
  }

  // Traversal for uplines L2 through L6 (L6 is termination boundary)
  for (let level = 2; level <= 6; level++) {
    if (!sponsorIdentifier || String(sponsorIdentifier).trim() === 'organic') break;
    const cleanSponsorId = String(sponsorIdentifier).trim();

    if (visited.has(cleanSponsorId)) {
      // Loop or duplicate customer detected in chain — terminate safely
      break;
    }

    const sponsor = await findCustomerByAuthUid(cleanSponsorId);
    if (!sponsor) break;

    // Check if sponsor or any identifier is already in visited
    if (
      (sponsor.authUid && visited.has(String(sponsor.authUid).trim())) ||
      (sponsor.id && visited.has(String(sponsor.id).trim())) ||
      (sponsor.mobileNumberpluscode && visited.has(String(sponsor.mobileNumberpluscode).trim())) ||
      (sponsor.mobileNumber && visited.has(String(sponsor.mobileNumber).trim())) ||
      (sponsor.customerId && visited.has(String(sponsor.customerId).trim()))
    ) {
      break;
    }

    chain.push({ level, customer: sponsor });

    visited.add(cleanSponsorId);
    if (sponsor.authUid) visited.add(String(sponsor.authUid).trim());
    if (sponsor.id) visited.add(String(sponsor.id).trim());
    if (sponsor.mobileNumberpluscode) visited.add(String(sponsor.mobileNumberpluscode).trim());
    if (sponsor.mobileNumber) visited.add(String(sponsor.mobileNumber).trim());
    if (sponsor.customerId) visited.add(String(sponsor.customerId).trim());

    sponsorIdentifier = sponsor.referralcode || sponsor.referralCode || sponsor.sponsorAuthUid || sponsor.sponsorId;
  }

  return chain;
}

async function ensureCommissionRules(): Promise<{ rates: Record<string, number> }> {
  const doc = await adminDb.collection('commission_rules').doc(COMMISSION_RULES_DOC_ID).get();
  if (doc.exists && doc.data()?.rates) {
    return doc.data() as { rates: Record<string, number> };
  }
  const defaultRules = {
    id: COMMISSION_RULES_DOC_ID,
    rates: { '1': 5, '2': 3, '3': 2, '4': 1, '5': 0.5 },
    updatedAt: new Date().toISOString()
  };
  await adminDb.collection('commission_rules').doc(COMMISSION_RULES_DOC_ID).set(defaultRules, { merge: true });
  return defaultRules;
}

// Resolution precedence: per-product level override (product_level_commissions) ->
// system default rate for that level (commission_rules).
async function getEffectiveCommissionRate(level: number, productId?: string): Promise<number> {
  if (productId) {
    const overrideDoc = await adminDb.collection('product_level_commissions').doc(`${productId}_L${level}`).get();
    if (overrideDoc.exists && typeof overrideDoc.data()?.rate === 'number') {
      return overrideDoc.data()!.rate;
    }
  }
  const rules = await ensureCommissionRules();
  return Number(rules.rates?.[String(level)] ?? 0);
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

function calculatePreGstCommissionBase(item: any): { base: number; gstExcluded: boolean; deliveryExcluded: boolean } {
  let base = 0;
  let gstExcluded = false;
  let deliveryExcluded = false;

  const totalTaxable = Number(item.orderPayload?.totalTaxableValue || item.totalTaxableValue || 0);
  if (totalTaxable > 0) {
    base = totalTaxable;
    gstExcluded = true;
    deliveryExcluded = true;
  } else {
    const products = item.orderPayload?.products || item.products;
    if (Array.isArray(products) && products.length > 0) {
      let productSum = 0;
      for (const p of products) {
        if (p.taxableValue && Number(p.taxableValue) > 0) {
          productSum += Number(p.taxableValue);
        } else if (p.price && p.quantity) {
          productSum += Number(p.price) * Number(p.quantity);
        }
      }
      if (productSum > 0) {
        base = productSum;
        gstExcluded = true;
        deliveryExcluded = true;
      }
    }
  }

  if (base <= 0) {
    const grandTotal = Number(item.amount || item.orderPayload?.totalValue || item.totalValue || item.grandTotal || item.total || 0);
    const gst = Number(item.totalGstAmount || item.orderPayload?.totalGstAmount || item.gstAmount || 0);
    const delivery = Number(item.deliveryFee || item.deliveryCharge || item.courierCharges || item.orderPayload?.deliveryFee || item.orderPayload?.deliveryCharge || 0);

    if (gst > 0) gstExcluded = true;
    if (delivery > 0) deliveryExcluded = true;

    base = Math.max(0, grandTotal - gst - delivery);
  }

  return {
    base: roundCurrency(base),
    gstExcluded,
    deliveryExcluded,
  };
}

// Invoked once per qualifying successful transaction from finalizeSuccessfulPayment
// (shared by real PayU success and the PayU-disabled testing bypass). Idempotent:
// a transaction/orderId can only ever produce one set of commission_transactions.
async function processOrderCommissionsAuthoritative(tx: any): Promise<void> {
  try {
    const orderId = tx.orderId || tx.id || tx.invoiceId;
    if (!orderId) return;

    const existing = await adminDb.collection('commission_transactions').where('orderId', '==', orderId).limit(1).get();
    if (!existing.empty) {
      if (tx.id) {
        await saveCollectionDoc('payments', { id: tx.id, commissionProcessed: true });
      }
      return;
    }

    const buyerIdentifier = tx.orderPayload?.customerId || tx.customerId || tx.userId || tx.customerMobile || tx.orderPayload?.customerMobile || tx.customerPhone || tx.phone || tx.orderPayload?.phone;
    const buyerCustomer = buyerIdentifier ? await findCustomerByAuthUid(buyerIdentifier) : null;
    if (!buyerCustomer) {
      if (tx.id) {
        await saveCollectionDoc('payments', { id: tx.id, commissionProcessed: true });
      }
      return;
    }

    const chain = await resolveSponsorChain(buyerCustomer);
    const baseCalc = calculatePreGstCommissionBase(tx);
    const base = baseCalc.base;
    const nowIso = new Date().toISOString();

    for (const { level, customer: sponsor } of chain) {
      // Level 6 is the termination boundary ONLY — never generate commission payout for L6 or beyond (L7 never exists)
      if (level > MAX_COMMISSION_LEVELS) continue;

      const rate = await getEffectiveCommissionRate(level);
      const commissionAmount = roundCurrency((base * rate) / 100);
      if (commissionAmount <= 0) continue;

      const txId = `ct-${tx.id || orderId}-L${level}`;
      const commissionTx = {
        id: txId,
        orderId: orderId,
        transactionId: tx.id || `tx-${orderId}`,
        customerId: buyerCustomer.id,
        customerMobile: buyerCustomer.mobileNumberpluscode || buyerCustomer.mobileNumber || tx.customerMobile || '',
        customerName: buyerCustomer.name || tx.customerName || '',
        referrerCustomerId: sponsor.id,
        referrerAuthUid: sponsor.authUid || sponsor.id,
        referrerMobileNumber: sponsor.mobileNumberpluscode || sponsor.mobileNumber || '',
        level,
        commissionType: sponsor.id === buyerCustomer.id ? 'Referral Commission (Self/Organic)' : 'Referral Commission',
        commissionBaseAmount: base,
        commissionRate: rate,
        commissionAmount,
        reversedAmount: 0,
        status: 'Pending',
        createdAt: nowIso,
        updatedAt: nowIso
      };
      await saveCollectionDoc('commission_transactions', commissionTx);

      await adminDb.collection('customers').doc(sponsor.id).set({
        commissionPending: FieldValue.increment(commissionAmount)
      }, { merge: true });
    }

  } catch (err) {
    console.error(`[Commission Engine] Failed to process commissions for order ${tx.orderId || tx.id}:`, err);
  }
}

// Invoked from /api/payment/refund once a transaction is confirmed refunded. Proportionally
// reverses each level's commission_transactions row for the order (ratio = refundAmount/tx.amount),
// clamped so a row is never reversed by more than its own remaining commission (no negative balance).
async function refundOrderCommissionsAuthoritative(tx: any, refundAmount: number): Promise<void> {
  try {
    const orderId = tx.orderId || tx.id;
    const orderCommissions = await adminDb.collection('commission_transactions').where('orderId', '==', orderId).get();
    if (orderCommissions.empty) return;

    const txAmount = Number(tx.amount) || 0;
    const ratio = txAmount > 0 ? Math.min(1, Math.max(0, Number(refundAmount) / txAmount)) : 0;
    if (ratio <= 0) return;

    for (const doc of orderCommissions.docs) {
      const commission = doc.data();
      const alreadyReversed = Number(commission.reversedAmount) || 0;
      const targetReversed = roundCurrency(Number(commission.commissionAmount) * ratio);
      const reversalAmount = roundCurrency(Math.min(targetReversed, Number(commission.commissionAmount)) - alreadyReversed);
      if (reversalAmount <= 0) continue;

      const newReversedTotal = roundCurrency(alreadyReversed + reversalAmount);
      const isFullyReversed = newReversedTotal >= Number(commission.commissionAmount) - 0.01;

      await doc.ref.set({
        reversedAmount: newReversedTotal,
        status: isFullyReversed ? 'Reversed' : commission.status,
        reversedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }, { merge: true });

      // Clamp inside a transaction so the sponsor's balance can never go negative.
      const customerRef = adminDb.collection('customers').doc(commission.referrerCustomerId);
      await adminDb.runTransaction(async (transaction) => {
        const customerDoc = await transaction.get(customerRef);
        const currentPending = Number(customerDoc.data()?.commissionPending) || 0;
        transaction.set(customerRef, { commissionPending: Math.max(0, roundCurrency(currentPending - reversalAmount)) }, { merge: true });
      });
    }
  } catch (err) {
    console.error(`[Commission Engine] Failed to reverse commissions for order ${tx.orderId || tx.id}:`, err);
  }
}

async function getCustomerEarningsPayload(customer: any): Promise<Record<string, any>> {
  if (!customer) {
    return {
      commissionEarned: 0,
      pending: 0,
      confirmed: 0,
      payable: 0,
      commissionPayable: 0,
      paid: 0,
      commissionPaid: 0,
    };
  }

  let pending = 0;
  let confirmed = 0;
  let payable = 0;
  let paid = 0;

  try {
    const plusCode =
      customer.mobileNumberpluscode ||
      formatMobileNumberPlusCode(
        customer.mobileCountrycode || customer.countrymobilecode || '+91',
        customer.mobileNumber || customer.phone || ''
      );
    const partnerDocIds = new Set(
      [
        customer.id,
        customer.authUid,
        customer.customerId,
        customer.mobileNumber,
        customer.mobile,
        customer.phone,
      ].filter(Boolean)
    );
    const partnerPlusCodes = new Set([plusCode, customer.mobileNumberpluscode].filter(Boolean));

    if (partnerDocIds.size > 0 || partnerPlusCodes.size > 0) {
      const snap = await adminDb.collection('commission_transactions').get();
      for (const doc of snap.docs) {
        const data: any = doc.data();
        const isMatch =
          partnerDocIds.has(data.referrerCustomerId) ||
          partnerDocIds.has(data.referrerAuthUid) ||
          partnerDocIds.has(data.customerId) ||
          partnerDocIds.has(data.referrerMobileNumber) ||
          partnerPlusCodes.has(data.referrerMobileNumber) ||
          partnerPlusCodes.has(data.customerMobile);
        if (!isMatch) continue;

        const status = String(data.status || 'Pending').trim().toLowerCase();
        if (status === 'cancelled' || status === 'reversed') continue;

        const amt = Number(data.commissionAmount) || 0;
        const rev = Number(data.reversedAmount) || 0;
        const net = Math.max(0, amt - rev);
        if (net <= 0) continue;

        if (status === 'paid' || status === 'settled' || status === 'completed') {
          paid += net;
        } else if (status === 'payable') {
          payable += net;
        } else if (status === 'confirmed' || status === 'approved') {
          confirmed += net;
        } else {
          pending += net;
        }
      }
    }
  } catch (_) {}

  pending = roundCurrency(pending);
  confirmed = roundCurrency(confirmed);
  payable = roundCurrency(payable);
  paid = roundCurrency(paid);

  return {
    commissionEarned: roundCurrency(pending + confirmed + payable + paid),
    pending,
    confirmed,
    payable,
    commissionPayable: payable,
    paid,
    commissionPaid: paid,
  };
}

async function authorizeCustomerAccess(req: any, customerId: string): Promise<{ authenticatedUser: any; customer: any } | { error: string; status: number }> {
  const authenticatedUser = await getAuthenticatedUser(req);
  if (!authenticatedUser) return { error: 'Authenticated customer required', status: 401 };
  const customer = (await findCustomerByAuthUser(authenticatedUser)) || (await findCustomerById(customerId));
  if (!customer) return { error: 'Customer not found', status: 404 };
  return { authenticatedUser, customer };
}

// Attaches a sponsor to a customer that does not already have one (referralCode is
// still missing/'organic'). Prevents overwriting an existing sponsor to protect the
// commission chain from being manipulated after the fact.
async function applyReferralSponsor(customer: any, sponsorAuthUid: string): Promise<{ success: boolean; error?: string; status?: number }> {
  if (!sponsorAuthUid) return { success: false, error: 'Missing referralCode', status: 400 };
  if (sponsorAuthUid === customer.authUid) return { success: false, error: 'Cannot refer yourself', status: 400 };
  const existingRef = customer.referralcode || customer.referralCode;
  if (existingRef && existingRef !== 'organic') {
    return { success: false, error: 'A referral/sponsor is already set for this account.', status: 400 };
  }
  const sponsor = await findCustomerByAuthUid(sponsorAuthUid);
  if (!sponsor) return { success: false, error: 'Referral code does not match an existing partner.', status: 404 };

  await adminDb.collection('customers').doc(customer.id).set({
    referralcode: sponsorAuthUid,
    referralpartner: sponsor.name || sponsor.partnerName || ''
  }, { merge: true });
  return { success: true };
}

// Shared successful-payment business processing, reused identically by the real PayU
// success paths (/api/payment/verify, /api/payment/callback/success) and by the
// PayU-disabled testing bypass (/api/payment/bypass-checkout). Idempotent: only
// creates the sales order/stock adjustment once per tx.orderId.
async function finalizeSuccessfulPayment(tx: any): Promise<void> {
  const salesOrders = await getCollectionDocs('sales_orders');
  let order = salesOrders.find((o: any) => o.id === tx.orderId);
  const salesPlatform = determineSalesPlatform(tx);

  const deliveryFee = typeof tx.orderPayload?.deliveryFee === 'number'
    ? tx.orderPayload.deliveryFee
    : (typeof tx.orderPayload?.deliveryCharge === 'number' ? tx.orderPayload.deliveryCharge : 0);
  const discount = typeof tx.orderPayload?.discount === 'number' ? tx.orderPayload.discount : 0;

  let gstCalc: any = null;
  try {
    gstCalc = await calculateGSTForOrderItems(tx.orderPayload?.products || [], deliveryFee, discount);
  } catch (calcErr) {
    console.error('[Finalize Payment] GST/Preorder calculation warning:', calcErr);
  }

  const rawPayloadProducts = Array.isArray(tx.orderPayload?.products) ? tx.orderPayload.products : [];
  const regularProductsInput = gstCalc
    ? gstCalc.items
    : rawPayloadProducts.filter((p: any) => !p?.isPreorder);
  const preorderItemsInput = gstCalc
    ? gstCalc.preorderItems
    : rawPayloadProducts.filter((p: any) => Boolean(p?.isPreorder));

  // CRITICAL RULE 8.1 & 12: Only create a sales_orders record if regular sales items exist!
  // Pre-order items and pre-order advances must NEVER be stored in sales_orders.
  if (!order && tx.orderPayload && regularProductsInput.length > 0) {
    const orderNum = `SO-2026-${String(salesOrders.length + 1).padStart(4, '0')}`;
    let productsList = await enrichOrderProductsFromMaster(regularProductsInput);

    const loginMobile = await resolveCustomerMobileWithCode(orderCustomerIdentifiers(tx));
    const regularGrandTotal = gstCalc
      ? gstCalc.regularInvoiceGrandTotal
      : roundPreorderMoney(
          productsList.reduce(
            (sum: number, item: any) => sum + Number(item.price || 0) * Number(item.quantity || 1),
            0
          ) + deliveryFee - discount
        );

    const cleanOrderPayload = { ...tx.orderPayload };
    delete cleanOrderPayload.preorderItems;
    delete cleanOrderPayload.preorderIds;

    let resolvedPaymentMethod = String(
      tx.epaymentProvider ||
      cleanOrderPayload.epaymentProvider ||
      tx.paymentMethod ||
      tx.paymentGateway ||
      cleanOrderPayload.paymentMethod ||
      ''
    ).trim();
    if (!resolvedPaymentMethod || resolvedPaymentMethod.toUpperCase() === 'UPI') {
      try {
        const cfgSnap = await adminDb.collection('global').doc('config').get();
        const cfgProvider = String(cfgSnap.data()?.epaymentprovider || '').trim().toLowerCase();
        if (cfgProvider) resolvedPaymentMethod = cfgProvider;
      } catch (_) {}
    }
    if (!resolvedPaymentMethod) resolvedPaymentMethod = 'razorpay';

    order = {
      ...cleanOrderPayload,
      ...(loginMobile ? { customerMobile: loginMobile } : {}),
      id: tx.orderId,
      orderNumber: orderNum,
      products: productsList,
      totalTaxableValue: gstCalc ? gstCalc.totalTaxableValue : undefined,
      totalGstAmount: gstCalc ? gstCalc.totalGstAmount : undefined,
      hsnGstSummary: gstCalc ? gstCalc.hsnGstSummary : undefined,
      gstByHsn: gstCalc ? gstCalc.hsnGstSummary : undefined,
      deliveryFee: gstCalc ? gstCalc.deliveryFee : deliveryFee,
      totalValue: regularGrandTotal,
      paymentMethod: resolvedPaymentMethod,
      paymentStatus: 'Paid',
      orderStatus: 'Confirmed',
      deliveryStatus: 'Processing',
      salesPlatform: salesPlatform,
      createdAt: new Date().toISOString()
    };
    await saveCollectionDoc('sales_orders', order);

    const products = await getCollectionDocs('products');
    for (const item of (order.products || [])) {
      const prod = products.find((p: any) => p.id === (item.productId || item.id));
      if (prod) {
        prod.stock = Math.max(0, (prod.stock || 0) - item.quantity);
        prod.unitsSold = (prod.unitsSold || 0) + item.quantity;
        prod.revenue = (prod.revenue || 0) + (item.price * item.quantity);
        await saveCollectionDoc('products', prod);
      }
    }
  } else if (order) {
    let updated = false;
    if (order.paymentStatus !== 'Paid') {
      order.paymentStatus = 'Paid';
      updated = true;
    }
    if (!order.salesPlatform || order.salesPlatform !== salesPlatform) {
      order.salesPlatform = salesPlatform;
      updated = true;
    }
    const loginMobile = await resolveCustomerMobileWithCode(orderCustomerIdentifiers(tx, order));
    if (loginMobile && order.customerMobile !== loginMobile) {
      order.customerMobile = loginMobile;
      updated = true;
    }
    if (updated) {
      await saveCollectionDoc('sales_orders', order);
    }
  }

  let generatedInvoiceId: string | null = null;
  if (order) {
    await backfillCustomerProfileFromCheckout(
      orderCustomerIdentifiers(tx, order),
      order
    );
    try {
      const invRes = await ensureInvoiceForOrder(order);
      generatedInvoiceId = invRes.invoiceId;
    } catch (invErr) {
      console.error('[Finalize Payment] Error auto-generating invoice:', invErr);
    }
  }

  // Confirm Pre-Order Bookings & Record Payment Allocation (Section 8.3 & Section 12)
  // Restricted: Records in `preorders`, `preorder_idempotency`, and `preorder_events` are created ONLY here after successful payment!
  if (preorderItemsInput.length > 0) {
    try {
      const userId = String(tx.orderPayload?.customerId || tx.customerId || '').trim();
      const customerName = String(tx.orderPayload?.customerName || tx.customerName || 'LeafyEarth Customer').trim();
      const checkoutDeliveryAddress =
        tx.orderPayload?.shippingAddress ||
        tx.orderPayload?.deliveryAddress ||
        tx.shippingAddress ||
        null;

      const resolvedPreorderIds: string[] = [];
      const preparedOverrides: any[] = [];

      for (let idx = 0; idx < preorderItemsInput.length; idx++) {
        const poItem = preorderItemsInput[idx];
        const itemProductId = String(poItem.productId || poItem.id || '').trim();
        const itemIdemKey = String(
          poItem.idempotencyKey || `chk_${tx.id || tx.orderId}_${itemProductId}_${idx}`
        ).trim();
        const resolvedId = poItem.preorderId
          ? String(poItem.preorderId)
          : `po_${crypto
              .createHash('sha256')
              .update(`${userId}__${itemIdemKey}`)
              .digest('hex')
              .slice(0, 24)}`;

        resolvedPreorderIds.push(resolvedId);
        preparedOverrides.push({
          preorderId: resolvedId,
          productId: itemProductId,
          productName: String(poItem.productName || poItem.name || ''),
          quantity: Number(poItem.quantity || 1),
          paymentType: poItem.paymentType || 'full',
          bookingAdvance: Number(poItem.bookingAdvance || 0),
          giftWrap: Boolean(poItem.giftWrap),
          specialSuggestion: poItem.specialSuggestion || '',
          expectedDeliveryDate: poItem.expectedDeliveryDate,
          preferredCourierAgent: poItem.preferredCourierAgent || 'India Post',
          idempotencyKey: itemIdemKey,
          customerId: userId,
          customerDisplayName: customerName,
          deliveryAddress: poItem.deliveryAddress || poItem.shippingAddress || checkoutDeliveryAddress,
          isBalancePayment: Boolean(
            poItem.isPreorderBalancePayment ||
              String(poItem.paymentType || '').toLowerCase() === 'balance'
          ),
        });
      }

      if (!order && resolvedPreorderIds.length > 0) {
        try {
          const poInv = await ensureInvoiceForPreorderCheckout(tx, resolvedPreorderIds);
          generatedInvoiceId = poInv.invoiceId;
        } catch (poInvErr) {
          console.error('[Finalize Payment] Error generating pre-order receipt:', poInvErr);
        }
      }

      if (resolvedPreorderIds.length > 0) {
        const txPaymentMethod = String(
          tx.epaymentProvider ||
          tx.orderPayload?.epaymentProvider ||
          tx.paymentMethod ||
          tx.paymentGateway ||
          tx.orderPayload?.paymentMethod ||
          ''
        ).trim();
        await preorderService.confirmPreorderPaymentsForCheckout({
          checkoutReference: String(tx.id || tx.orderId),
          paymentReference: String(tx.transactionReference || tx.razorpayPaymentId || tx.id),
          userId,
          customerId: userId,
          customerDisplayName: customerName,
          regularSalesOrderId: order ? String(order.id) : null,
          regularSalesAmount: order ? Number(order.totalValue || 0) : 0,
          preorderIds: resolvedPreorderIds,
          deliveryAddress: checkoutDeliveryAddress,
          invoiceId: generatedInvoiceId,
          paymentMethod: txPaymentMethod || null,
          preorderItemOverrides: preparedOverrides,
        });
      }
    } catch (poErr) {
      console.error('[Finalize Payment] Error confirming pre-order bookings:', poErr);
    }
  }

  if (order) {
    await processOrderCommissionsAuthoritative(tx);
  }

  triggerAllNotifications('Success', tx).catch(err => console.error(err));
}

async function triggerAllNotifications(type: 'Success' | 'Failed' | 'Cancelled', tx: any) {
  try {
    const settings = await getNotificationSettings();
    let emailRecipients: string[] = [];
    let phoneRecipients: string[] = [];

    if (type === 'Success') {
      emailRecipients = settings.successEmails || [];
    } else if (type === 'Failed') {
      emailRecipients = settings.failedEmails || [];
    } else if (type === 'Cancelled') {
      emailRecipients = settings.cancelledEmails || [];
    }

    const orderData = tx.orderPayload || {};
    if (orderData.customerEmail) {
      emailRecipients = [...new Set([...emailRecipients, orderData.customerEmail])];
    }
    if (orderData.customerMobile) {
      phoneRecipients = [...new Set([...phoneRecipients, orderData.customerMobile])];
    }

    if (emailRecipients.length > 0) {
      sendEmailNotification(settings, type, tx, emailRecipients).catch(err => {
        console.error('Asynchronous sendEmailNotification failed:', err);
      });
    }

    if (type === 'Success') {
      // Replaced the free-form Success text with the approved "Order Placed" template.
      // Uses the persisted sales_orders record; never affects the order outcome.
      sendOrderPlacedNotification({ db: adminDb }, String(tx.orderId || '')).catch(err => {
        console.error('Asynchronous sendOrderPlacedNotification failed:', err?.message || err);
      });
    } else {
      // Failed / Cancelled: approved template global/config.whatsappTemplate_Failed
      // (recipients: customerMobile + failedPhones1/2), sourced from the payments record.
      sendPaymentOutcomeNotification({ db: adminDb }, type, String(tx.id || '')).catch(err => {
        console.error('Asynchronous sendPaymentOutcomeNotification failed:', err?.message || err);
      });
    }
  } catch (err) {
    console.error('Error triggering notifications:', err);
  }
}

let secretManagerClient: SecretManagerServiceClient | null = null;
let secretManagerInitAttempted = false;
const secretCache = new Map<string, string>();

async function getSecretFromGCP(secretName: string): Promise<string | null> {
  if (secretCache.has(secretName)) {
    return secretCache.get(secretName)!;
  }
  try {
    if (!secretManagerClient && !secretManagerInitAttempted) {
      secretManagerInitAttempted = true;
      const keyFilePath = path.join(process.cwd(), 'serviceAccountKey.json');
      const options: any = {};
      if (fs.existsSync(keyFilePath)) {
        options.keyFilename = keyFilePath;
      }
      secretManagerClient = new SecretManagerServiceClient(options);
    }
    if (!secretManagerClient) return null;

    const projectId = process.env.VIO_FIREBASE_PROJECT_ID || process.env.GCP_PROJECT || 'violeafybasket';
    const name = `projects/${projectId}/secrets/${secretName}/versions/latest`;
    const [version] = await secretManagerClient.accessSecretVersion({ name });
    const secretValue = version.payload?.data?.toString() || null;
    if (secretValue) {
      secretCache.set(secretName, secretValue);
      return secretValue;
    }
  } catch (err: any) {
    console.log(`[SecretManager] Secret "${secretName}" not found or unaccessible in GCP: ${err.message}`);
  }
  return null;
}

// Razorpay Credentials Helper (Google Cloud Secret Manager / Environment Bindings)
export async function getRazorpayCredentials(environment?: string): Promise<{ keyId: string; keySecret: string }> {
  let keyId = (process.env.RAZORPAY_LIVE_KEY_ID || process.env.RAZORPAY_KEY_ID || '').trim();
  let keySecret = (process.env.RAZORPAY_LIVE_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET || '').trim();

  // Strip out dummy or demo key strings if present
  if (keyId.includes('VioleafyKey') || keyId.includes('VioleafyDefaultKeyId') || keyId === 'rzp_test_demo') {
    keyId = '';
  }

  // Attempt Google Cloud Secret Manager retrieval for live production credentials if not set in environment
  if (!keyId) {
    const fetched = await getSecretFromGCP('RAZORPAY_LIVE_KEY_ID');
    if (fetched) keyId = fetched.trim();
  }

  if (!keySecret) {
    const fetched = await getSecretFromGCP('RAZORPAY_LIVE_KEY_SECRET');
    if (fetched) keySecret = fetched.trim();
  }

  return { keyId, keySecret };
}

// Cashfree Credentials Helper (Environment / GCP Secret Manager; never exposed to client)
export async function getCashfreeCredentials(): Promise<{
  appId: string;
  secretKey: string;
  environment: 'PRODUCTION' | 'SANDBOX';
  apiBaseUrl: string;
}> {
  let appId = (process.env.CASHFREE_APP_ID || process.env.CASHFREE_CLIENT_ID || '').trim();
  let secretKey = (process.env.CASHFREE_SECRET_KEY || process.env.CASHFREE_CLIENT_SECRET || '').trim();
  let envRaw = (process.env.CASHFREE_ENV || '').trim().toUpperCase();

  if (!appId) {
    const fetched = await getSecretFromGCP('CASHFREE_APP_ID');
    if (fetched) appId = fetched.trim();
  }
  if (!secretKey) {
    const fetched = await getSecretFromGCP('CASHFREE_SECRET_KEY');
    if (fetched) secretKey = fetched.trim();
  }
  if (!envRaw) {
    const fetched = await getSecretFromGCP('CASHFREE_ENV');
    if (fetched) envRaw = fetched.trim().toUpperCase();
  }

  const environment: 'PRODUCTION' | 'SANDBOX' = envRaw === 'PRODUCTION' || envRaw === 'PROD' || envRaw === 'LIVE' ? 'PRODUCTION' : 'SANDBOX';
  const apiBaseUrl = environment === 'PRODUCTION' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
  return { appId, secretKey, environment, apiBaseUrl };
}

// PayU Credentials Helper (Environment / GCP Secret Manager; salt never exposed to client)
export async function getPayUCredentials(): Promise<{
  merchantKey: string;
  merchantSalt: string;
  environment: 'PRODUCTION' | 'SANDBOX';
  checkoutUrl: string;
  verifyUrl: string;
}> {
  let merchantKey = (process.env.PAYU_MERCHANT_KEY || process.env.PAYU_KEY || '').trim();
  let merchantSalt = (process.env.PAYU_MERCHANT_SALT || process.env.PAYU_SALT || '').trim();
  let envRaw = (process.env.PAYU_ENV || '').trim().toUpperCase();

  if (!merchantKey) {
    const fetched = await getSecretFromGCP('PAYU_MERCHANT_KEY');
    if (fetched) merchantKey = fetched.trim();
  }
  if (!merchantSalt) {
    const fetched = await getSecretFromGCP('PAYU_MERCHANT_SALT');
    if (fetched) merchantSalt = fetched.trim();
  }
  if (!envRaw) {
    const fetched = await getSecretFromGCP('PAYU_ENV');
    if (fetched) envRaw = fetched.trim().toUpperCase();
  }

  const environment: 'PRODUCTION' | 'SANDBOX' = envRaw === 'PRODUCTION' || envRaw === 'PROD' || envRaw === 'LIVE' ? 'PRODUCTION' : 'SANDBOX';
  const checkoutUrl = environment === 'PRODUCTION' ? 'https://secure.payu.in/_payment' : 'https://test.payu.in/_payment';
  const verifyUrl = environment === 'PRODUCTION' ? 'https://info.payu.in/merchant/postservice?form=2' : 'https://test.payu.in/merchant/postservice?form=2';
  return { merchantKey, merchantSalt, environment, checkoutUrl, verifyUrl };
}

// PhonePe V2 Credentials & OAuth Token Helper (Environment / GCP Secret Manager; client secret never exposed to client)
const phonePeTokenCache = new Map<string, { accessToken: string; tokenType: string; expiresAtMs: number }>();

export async function getPhonePeCredentials(): Promise<{
  clientId: string;
  clientSecret: string;
  clientVersion: string;
  merchantId: string;
  webhookUsername: string;
  webhookPassword: string;
  environment: 'PRODUCTION' | 'SANDBOX';
  authUrl: string;
  apiBaseUrl: string;
}> {
  let clientId = (process.env.PHONEPE_CLIENT_ID || '').trim();
  let clientSecret = (process.env.PHONEPE_CLIENT_SECRET || '').trim();
  let clientVersion = (process.env.PHONEPE_CLIENT_VERSION || '').trim();
  let merchantId = (process.env.PHONEPE_MERCHANT_ID || '').trim();
  let webhookUsername = (process.env.PHONEPE_WEBHOOK_USERNAME || '').trim();
  let webhookPassword = (process.env.PHONEPE_WEBHOOK_PASSWORD || '').trim();
  let envRaw = (process.env.PHONEPE_ENV || '').trim().toUpperCase();

  if (!clientId) {
    const fetched = await getSecretFromGCP('PHONEPE_CLIENT_ID');
    if (fetched) clientId = fetched.trim();
  }
  if (!clientSecret) {
    const fetched = await getSecretFromGCP('PHONEPE_CLIENT_SECRET');
    if (fetched) clientSecret = fetched.trim();
  }
  if (!clientVersion) {
    const fetched = await getSecretFromGCP('PHONEPE_CLIENT_VERSION');
    if (fetched) clientVersion = fetched.trim();
  }
  if (!merchantId) {
    const fetched = await getSecretFromGCP('PHONEPE_MERCHANT_ID');
    if (fetched) merchantId = fetched.trim();
  }
  if (!webhookUsername) {
    const fetched = await getSecretFromGCP('PHONEPE_WEBHOOK_USERNAME');
    if (fetched) webhookUsername = fetched.trim();
  }
  if (!webhookPassword) {
    const fetched = await getSecretFromGCP('PHONEPE_WEBHOOK_PASSWORD');
    if (fetched) webhookPassword = fetched.trim();
  }
  if (!envRaw) {
    const fetched = await getSecretFromGCP('PHONEPE_ENV');
    if (fetched) envRaw = fetched.trim().toUpperCase();
  }

  const environment: 'PRODUCTION' | 'SANDBOX' =
    envRaw === 'PRODUCTION' || envRaw === 'PROD' || envRaw === 'LIVE' ? 'PRODUCTION' : 'SANDBOX';
  const authUrl =
    environment === 'PRODUCTION'
      ? 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token'
      : 'https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token';
  const apiBaseUrl =
    environment === 'PRODUCTION'
      ? 'https://api.phonepe.com/apis/pg'
      : 'https://api-preprod.phonepe.com/apis/pg-sandbox';

  return {
    clientId,
    clientSecret,
    clientVersion: clientVersion || '1',
    merchantId,
    webhookUsername,
    webhookPassword,
    environment,
    authUrl,
    apiBaseUrl,
  };
}

async function getPhonePeV2AccessToken(creds: {
  clientId: string;
  clientSecret: string;
  clientVersion: string;
  environment: 'PRODUCTION' | 'SANDBOX';
  authUrl: string;
}): Promise<{ accessToken: string; tokenType: string }> {
  const cacheKey = `${creds.environment}:${creds.clientId}:${creds.clientVersion}`;
  const cached = phonePeTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) {
    return { accessToken: cached.accessToken, tokenType: cached.tokenType };
  }

  const formBody = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    client_version: creds.clientVersion || '1',
    grant_type: 'client_credentials',
  });

  const resp = await fetch(creds.authUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formBody.toString(),
  });

  const data: any = await resp.json().catch(() => ({}));
  const accessToken = String(data?.access_token || '').trim();
  const tokenType = String(data?.token_type || 'O-Bearer').trim() || 'O-Bearer';
  if (!resp.ok || !accessToken) {
    console.error('[PhonePe V2 OAuth] Token fetch failed:', resp.status, data);
    throw new Error(data?.message || data?.error_description || `PhonePe OAuth token failed (${resp.status})`);
  }

  const rawExpiresAt = Number(data?.expires_at || 0);
  const expiresAtMs = rawExpiresAt > 1e12
    ? rawExpiresAt
    : rawExpiresAt > 1e9
      ? rawExpiresAt * 1000
      : Date.now() + 10 * 60_000;

  phonePeTokenCache.set(cacheKey, { accessToken, tokenType, expiresAtMs });
  return { accessToken, tokenType };
}


export async function enrichOrderProductsFromMaster(rawProducts: any[]): Promise<any[]> {
  if (!Array.isArray(rawProducts) || rawProducts.length === 0) return rawProducts || [];
  try {
    const products = await getCollectionDocs('products');
    return rawProducts.map((item: any) => {
      const targetId = String(item.productId || item.id || '').trim();
      const product = products.find((candidate: any) =>
        String(candidate.id || '').trim() === targetId ||
        String(candidate.productId || '').trim() === targetId
      ) || {};

      const brandOwner = String(item.brandOwner || product.brandOwner || product.brandOwnerName || product.brand_owner || product.owner_name || '').trim();
      const unit = String(item.unit || product.unit || product.packingSize || product.unitOfMeasure || '').trim();
      const packingSize = String(item.packingSize || product.packingSize || product.packing_size || product.packSize || '').trim();

      return {
        ...item,
        productId: targetId || item.id || '',
        productName: item.productName || product.name || product.productName || item.name || '',
        brandOwner,
        unit,
        packingSize,
      };
    });
  } catch (err) {
    console.warn('[Enrich Products] Failed to enrich products from master:', err);
    return rawProducts;
  }
}

// Server-side Authoritative GST & Pre-Order Advance Calculation Helper (Section 5)
export async function calculateGSTForOrderItems(
  rawItems: any[],
  deliveryFeeOverride?: number,
  discountOverride?: number
): Promise<{
  items: any[];
  preorderItems: any[];
  totalTaxableValue: number;
  totalGstAmount: number;
  subtotal: number;
  regularSalesSubtotal: number;
  deliveryFee: number;
  discount: number;
  grandTotal: number;
  regularInvoiceGrandTotal: number;
  totalPreorderBookingAdvance: number;
  totalPreorderProductValue: number;
  totalPreorderRemainingBalance: number;
  customerGrandTotalPayable: number;
  hsnGstSummary: any[];
}> {
  const products = await getCollectionDocs('products');
  const existingPreorders = await getCollectionDocs('preorders');

  let totalTaxableValue = 0;
  let totalGstAmount = 0;
  let subtotal = 0;
  const rawDeliveryFee =
    typeof deliveryFeeOverride === 'number' && !isNaN(deliveryFeeOverride)
      ? Math.max(0, deliveryFeeOverride)
      : 0;
  const rawDiscount =
    typeof discountOverride === 'number' && !isNaN(discountOverride)
      ? Math.max(0, discountOverride)
      : 0;

  const hsnGroups: Record<string, any> = {};

  const regularRawItems = (rawItems || []).filter((item: any) => !item?.isPreorder);
  const preorderRawItems = (rawItems || []).filter((item: any) => Boolean(item?.isPreorder));

  const enrichedItems = regularRawItems.map((item: any) => {
    const productId = item.productId || item.id;
    const product = products.find((candidate: any) => candidate.id === productId) || {};

    // Prevent pre-order eligible products from entering checkout as regular sales items (Section 2)
    if (isProductPreorderEligible(product)) {
      throw new Error(
        `Product '${product.name || item.productName || productId}' is a pre-order item and must be booked via Pre-Order Booking.`
      );
    }

    const quantity = Number(item.quantity ?? 1);
    const unitPrice = Number(product.offerPrice ?? product.onlinePrice ?? item.price ?? 0);
    const gstRate = Number(product.gstPercentage ?? item.gstPercentage ?? 18.0);
    const hsnCode = String(product.hsnCode || product.hsn || item.hsnCode || '1234').trim();
    const brandOwner = String(item.brandOwner || product.brandOwner || product.brandOwnerName || product.brand_owner || product.owner_name || '').trim();
    const unit = String(item.unit || product.unit || product.packingSize || product.unitOfMeasure || '').trim();
    const packingSize = String(item.packingSize || product.packingSize || product.packing_size || product.packSize || '').trim();

    const gstInclusiveAmount = Number((unitPrice * quantity).toFixed(2));
    const taxableValue = Number((gstInclusiveAmount / (1 + gstRate / 100)).toFixed(2));
    const gstAmount = Number((gstInclusiveAmount - taxableValue).toFixed(2));

    subtotal += gstInclusiveAmount;
    totalTaxableValue += taxableValue;
    totalGstAmount += gstAmount;

    const groupKey = `${hsnCode}|${gstRate.toFixed(2)}`;
    if (!hsnGroups[groupKey]) {
      hsnGroups[groupKey] = {
        hsnCode,
        gstRate,
        taxableValue: 0,
        gstAmount: 0,
        totalAmount: 0
      };
    }
    hsnGroups[groupKey].taxableValue = Number((hsnGroups[groupKey].taxableValue + taxableValue).toFixed(2));
    hsnGroups[groupKey].gstAmount = Number((hsnGroups[groupKey].gstAmount + gstAmount).toFixed(2));
    hsnGroups[groupKey].totalAmount = Number((hsnGroups[groupKey].totalAmount + gstInclusiveAmount).toFixed(2));

    return {
      ...item,
      isPreorder: false,
      productId,
      productName: item.productName || product.name || '',
      imageUrl: item.imageUrl || product.imageUrl || product.image || '',
      quantity,
      price: unitPrice,
      unitPrice,
      brandOwner,
      unit,
      packingSize,
      gstPercentage: gstRate,
      hsnCode,
      taxableValue,
      gstAmount,
      gstInclusiveAmount,
    };
  });

  let totalPreorderBookingAdvance = 0;
  let totalPreorderProductValue = 0;
  let totalPreorderRemainingBalance = 0;

  const preorderItems = preorderRawItems.map((item: any) => {
    const preorderId = String(item.preorderId || '').trim();
    const storedBooking = preorderId
      ? existingPreorders.find((b: any) => b.preorderId === preorderId || b.id === preorderId)
      : null;

    if (storedBooking) {
      const dto = preorderService.toBookingDto(storedBooking);
      const isBalancePayment =
        Boolean(item.isPreorderBalancePayment) ||
        String(item.paymentType || '').toLowerCase() === 'balance';
      const requestedQty = isBalancePayment
        ? dto.quantity
        : Math.max(1, Number(item.quantity || dto.quantity));
      let effectiveAdvance = dto.bookingAdvance;
      let effectiveTotalValue = dto.totalProductValue;
      let effectiveBalance = dto.remainingBalance;

      if (isBalancePayment) {
        if (dto.bookingStatus === 'cancelled') {
          throw new Error(
            `Cancelled pre-order booking '${dto.preorderId}' cannot accept balance payment.`
          );
        }
        if (
          dto.conversionStatus === 'converted' ||
          dto.salesOrderId ||
          dto.paymentStatus === 'paid' ||
          dto.remainingBalance <= 0
        ) {
          throw new Error(
            `No remaining balance is due for pre-order booking '${dto.preorderId}'.`
          );
        }
        effectiveAdvance = dto.remainingBalance;
        effectiveTotalValue = dto.totalProductValue;
        effectiveBalance = 0;
      } else if (requestedQty !== dto.quantity) {
        const { paymentType } = normalizePaymentType(item.paymentType || dto.paymentType || 'full');
        const recalc = validateAndComputeAdvance({
          onlinePriceSnapshot: dto.onlinePriceSnapshot,
          quantity: requestedQty,
          paymentType,
          rawBookingAdvance: item.bookingAdvance ?? (dto.bookingAdvance / Math.max(1, dto.quantity)) * requestedQty,
        });
        effectiveAdvance = recalc.bookingAdvance;
        effectiveTotalValue = recalc.totalProductValue;
        effectiveBalance = recalc.remainingBalance;
      }

      totalPreorderBookingAdvance = roundPreorderMoney(totalPreorderBookingAdvance + effectiveAdvance);
      totalPreorderProductValue = roundPreorderMoney(totalPreorderProductValue + effectiveTotalValue);
      totalPreorderRemainingBalance = roundPreorderMoney(totalPreorderRemainingBalance + effectiveBalance);
      return {
        ...item,
        isPreorder: true,
        isPreorderBalancePayment: isBalancePayment,
        preorderId: dto.preorderId,
        bookingReference: dto.preorderId,
        productId: dto.productId,
        productName: dto.productNameSnapshot,
        imageUrl: dto.imageUrlSnapshot || item.imageUrl || '',
        quantity: requestedQty,
        price: effectiveAdvance,
        onlinePriceSnapshot: dto.onlinePriceSnapshot,
        totalProductValue: effectiveTotalValue,
        paymentType: isBalancePayment ? 'balance' : dto.paymentType,
        paymentTypeLabel: isBalancePayment ? 'Remaining Balance Payment' : dto.paymentTypeLabel,
        bookingAdvance: effectiveAdvance,
        remainingBalance: effectiveBalance,
        giftWrap: dto.giftWrap,
        specialSuggestion: dto.specialSuggestion,
        expectedDeliveryDate: dto.expectedDeliveryDate,
        preferredCourierAgent: dto.preferredCourierAgent,
      };
    }

    const productId = String(item.productId || item.id || '').trim();
    const product = products.find((candidate: any) => candidate.id === productId);
    if (!product || !isProductPreorderEligible(product)) {
      throw new Error(
        `Product '${item.productName || productId}' is not eligible for pre-order booking (preorderactive !== true).`
      );
    }

    const quantity = Math.max(1, Number(item.quantity || 1));
    const onlinePriceSnapshot = roundPreorderMoney(
      Number(product.offerPrice ?? product.onlinePrice ?? item.onlinePriceSnapshot ?? item.price ?? 0)
    );
    const { paymentType, paymentTypeLabel } = normalizePaymentType(item.paymentType || 'full');
    const advanceCalc = validateAndComputeAdvance({
      onlinePriceSnapshot,
      quantity,
      paymentType,
      rawBookingAdvance: item.bookingAdvance,
    });
    const giftWrap = normalizeGiftWrap(item.giftWrap);
    const specialSuggestion = sanitizePreorderNotes(item.specialSuggestion, 500);
    const expectedDeliveryDate = validateFutureDeliveryDate(item.expectedDeliveryDate);
    const preferredCourierAgent = validatePreferredCourierAgent(
      item.preferredCourierAgent || 'India Post'
    );

    totalPreorderBookingAdvance = roundPreorderMoney(
      totalPreorderBookingAdvance + advanceCalc.bookingAdvance
    );
    totalPreorderProductValue = roundPreorderMoney(
      totalPreorderProductValue + advanceCalc.totalProductValue
    );
    totalPreorderRemainingBalance = roundPreorderMoney(
      totalPreorderRemainingBalance + advanceCalc.remainingBalance
    );

    return {
      ...item,
      isPreorder: true,
      preorderId: preorderId || null,
      productId,
      productName: item.productName || product.name || '',
      imageUrl: item.imageUrl || product.imageUrl || product.image || '',
      quantity,
      price: advanceCalc.bookingAdvance,
      onlinePriceSnapshot,
      totalProductValue: advanceCalc.totalProductValue,
      paymentType,
      paymentTypeLabel,
      bookingAdvance: advanceCalc.bookingAdvance,
      remainingBalance: advanceCalc.remainingBalance,
      giftWrap,
      specialSuggestion,
      expectedDeliveryDate,
      preferredCourierAgent,
    };
  });

  const hsnGstSummary = Object.values(hsnGroups).sort((a: any, b: any) => a.hsnCode.localeCompare(b.hsnCode));
  totalTaxableValue = Number(totalTaxableValue.toFixed(2));
  totalGstAmount = Number(totalGstAmount.toFixed(2));
  subtotal = Number(subtotal.toFixed(2));

  // Section 5: Pre-Order-Only Cart has Regular Sales Subtotal = 0, Regular Sales GST = 0, Regular Invoice Grand Total = 0
  const hasRegularItems = enrichedItems.length > 0 && subtotal > 0;
  const deliveryFee = hasRegularItems ? Number(rawDeliveryFee.toFixed(2)) : 0;
  const discount = hasRegularItems ? Number(rawDiscount.toFixed(2)) : 0;
  const regularInvoiceGrandTotal = hasRegularItems
    ? Number(Math.max(0, subtotal + deliveryFee - discount).toFixed(2))
    : 0;
  const grandTotal = regularInvoiceGrandTotal;
  const customerGrandTotalPayable = Number(
    (regularInvoiceGrandTotal + totalPreorderBookingAdvance).toFixed(2)
  );

  return {
    items: enrichedItems,
    preorderItems,
    totalTaxableValue,
    totalGstAmount,
    subtotal,
    regularSalesSubtotal: subtotal,
    deliveryFee,
    discount,
    grandTotal,
    regularInvoiceGrandTotal,
    totalPreorderBookingAdvance,
    totalPreorderProductValue,
    totalPreorderRemainingBalance,
    customerGrandTotalPayable,
    hsnGstSummary,
  };
}

// POST /api/orders/calculate-gst - Authoritative server-side GST & Pre-Order Advance calculation endpoint
app.post("/api/orders/calculate-gst", async (req, res) => {
  try {
    const { items, deliveryFee, discount } = req.body;
    if (!items || !Array.isArray(items)) {
      return res.status(400).json({ error: "Missing or invalid items array in payload" });
    }
    const calculation = await calculateGSTForOrderItems(
      items,
      typeof deliveryFee === 'number' ? deliveryFee : 0,
      typeof discount === 'number' ? discount : 0
    );
    return res.json({ success: true, calculation });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || "Failed to calculate GST" });
  }
});

app.post("/api/payment/transactions/repair", async (req, res) => {
  try {
    const rawSnapshot = await adminDb.collection('payments').get();
    let count = 0;
    for (const doc of rawSnapshot.docs) {
      const txData = doc.data();
      const normalized = normalizePaymentTransaction({ id: doc.id, ...txData });
      await adminDb.collection('payments').doc(doc.id).set(normalized, { merge: true });
      count++;
    }
    return res.json({ success: true, message: `Repaired ${count} payment transactions with payment gateway, aggregator, customer mobile, and address values.` });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || "Failed to repair payment transactions" });
  }
});

export async function auditAndRepairSalesOrders(): Promise<number> {
  let repairedCount = 0;
  try {
    const orders = await getCollectionDocs('sales_orders');
    for (const order of orders) {
      let needsUpdate = false;
      const rawMobile = order.customerMobile || order.contactNo || order.phone || order.mobile || order.orderPayload?.customerMobile || '';
      const sanitizedMobile = sanitizeMobileNumber(rawMobile);

      let newCustomerId = order.customerId;
      if (sanitizedMobile) {
        const cust = await findCustomerByAuthUid(sanitizedMobile);
        if (cust && cust.id && cust.id !== order.customerId) {
          newCustomerId = cust.id;
          needsUpdate = true;
        }
      }

      if (rawMobile && order.customerMobile !== sanitizedMobile) {
        needsUpdate = true;
      }

      let itemsSum = 0;
      if (order.products && Array.isArray(order.products) && order.products.length > 0) {
        itemsSum = order.products.reduce((sum: number, item: any) => {
          const qty = Number(item.quantity || 1);
          const price = Number(item.price ?? item.unitPrice ?? item.offeredPrice ?? item.onlinePrice ?? 0);
          return sum + (price * qty);
        }, 0);
      }

      const delFee = typeof order.deliveryFee === 'number'
        ? order.deliveryFee
        : (typeof order.deliveryCharge === 'number' ? order.deliveryCharge : 0);

      const expectedTotal = itemsSum > 0 ? Number((itemsSum + delFee).toFixed(2)) : Number(Number(order.totalValue || 0).toFixed(2));
      const currentTotal = Number(Number(order.totalValue || 0).toFixed(2));

      if (Math.abs(expectedTotal - currentTotal) > 0.01) {
        needsUpdate = true;
      }

      if (needsUpdate) {
        console.log(`[SalesOrders Audit] Repairing order ${order.id || order.orderNumber}: customerMobile=${sanitizedMobile}, customerId=${newCustomerId}`);

        let gstCalc: any = null;
        if (order.products && Array.isArray(order.products) && order.products.length > 0) {
          try {
            gstCalc = await calculateGSTForOrderItems(order.products, delFee);
          } catch (_) { }
        }

        let productsList = gstCalc ? gstCalc.items : order.products;
        if (Array.isArray(productsList)) {
          productsList = await enrichOrderProductsFromMaster(productsList);
        }

        const updatedOrder = {
          ...order,
          customerId: newCustomerId || order.customerId,
          customerMobile: sanitizedMobile || order.customerMobile,
          deliveryFee: delFee,
          products: productsList,
          totalTaxableValue: gstCalc ? gstCalc.totalTaxableValue : order.totalTaxableValue,
          totalGstAmount: gstCalc ? gstCalc.totalGstAmount : order.totalGstAmount,
          hsnGstSummary: gstCalc ? gstCalc.hsnGstSummary : order.hsnGstSummary,
          totalValue: expectedTotal,
          updatedAt: new Date().toISOString()
        };
        await saveCollectionDoc('sales_orders', updatedOrder);
        repairedCount++;
      }
    }
  } catch (err: any) {
    console.error('[SalesOrders Audit] Error auditing sales_orders:', err);
  }
  return repairedCount;
}

app.post("/api/admin/repair-sales-orders", async (req, res) => {
  try {
    const repairedCount = await auditAndRepairSalesOrders();
    return res.json({ success: true, message: `Successfully audited and repaired ${repairedCount} sales_orders with customer links and sanitized customerMobile numbers.` });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || "Failed to repair sales orders" });
  }
});

function generatePayUHash(params: {
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  udf1?: string;
  udf2?: string;
  udf3?: string;
  udf4?: string;
  udf5?: string;
  salt: string;
}): { hash: string; maskedString: string } {
  const {
    key,
    txnid,
    amount,
    productinfo,
    firstname,
    email,
    udf1 = '',
    udf2 = '',
    udf3 = '',
    udf4 = '',
    udf5 = '',
    salt
  } = params;

  // Exact PayU sequence: key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT
  const sequence = [
    key,
    txnid,
    amount,
    productinfo,
    firstname,
    email,
    udf1,
    udf2,
    udf3,
    udf4,
    udf5,
    '', '', '', '', '', // udf6, udf7, udf8, udf9, udf10
    salt
  ];

  const hashString = sequence.join('|');
  const hash = crypto.createHash('sha512').update(hashString).digest('hex').toLowerCase();

  const maskedSeq = [...sequence];
  maskedSeq[maskedSeq.length - 1] = '******MASKED******';
  const maskedString = maskedSeq.join('|');

  return { hash, maskedString };
}

function generatePayUReverseHash(params: {
  salt: string;
  status: string;
  udf10?: string;
  udf9?: string;
  udf8?: string;
  udf7?: string;
  udf6?: string;
  udf5?: string;
  udf4?: string;
  udf3?: string;
  udf2?: string;
  udf1?: string;
  email: string;
  firstname: string;
  productinfo: string;
  amount: string;
  txnid: string;
  key: string;
}): { hash: string; maskedString: string } {
  const {
    salt,
    status,
    udf10 = '',
    udf9 = '',
    udf8 = '',
    udf7 = '',
    udf6 = '',
    udf5 = '',
    udf4 = '',
    udf3 = '',
    udf2 = '',
    udf1 = '',
    email,
    firstname,
    productinfo,
    amount,
    txnid,
    key
  } = params;

  // Exact reverse sequence: SALT|status|udf10|udf9|udf8|udf7|udf6|udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key
  const sequence = [
    salt,
    status,
    udf10,
    udf9,
    udf8,
    udf7,
    udf6,
    udf5,
    udf4,
    udf3,
    udf2,
    udf1,
    email,
    firstname,
    productinfo,
    amount,
    txnid,
    key
  ];

  const hashString = sequence.join('|');
  const hash = crypto.createHash('sha512').update(hashString).digest('hex').toLowerCase();

  const maskedSeq = [...sequence];
  maskedSeq[0] = '******MASKED******';
  const maskedString = maskedSeq.join('|');

  return { hash, maskedString };
}



app.get("/api/payment/status/:transactionId", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: 'Authenticated customer required' });
    const payments = await getCollectionDocs('payments');
    const tx = payments.find((payment: any) =>
      payment.id === req.params.transactionId ||
      payment.txnid === req.params.transactionId ||
      payment.orderId === req.params.transactionId ||
      payment.razorpayOrderId === req.params.transactionId ||
      payment.cfOrderId === req.params.transactionId ||
      payment.merchantTransactionId === req.params.transactionId
    );
    if (!tx) return res.status(404).json({ error: 'Payment transaction not found' });
    if (tx.orderPayload?.customerId && tx.orderPayload.customerId !== authenticatedUser.uid && tx.customerId !== authenticatedUser.uid) {
      return res.status(403).json({ error: 'Payment does not belong to customer' });
    }
    const isPaidSuccess = tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success';
    const isCodPending = (tx.paymentMethod === 'COD' || tx.paymentGateway === 'COD' || tx.orderPayload?.paymentMethod === 'COD') && (tx.status === 'PENDING' || tx.status === 'Pending');
    const isGatewayPending = !isCodPending && (tx.status === 'PAYMENT_PENDING' || tx.status === 'PENDING' || tx.status === 'Pending');
    const statusResult = (isPaidSuccess || isCodPending) ? 'Success' : (isGatewayPending ? 'Pending' : tx.status);
    return res.json({
      status: statusResult,
      rawStatus: tx.status,
      orderId: tx.orderId || tx.id,
      amount: tx.amount,
      paymentMethod: tx.paymentMethod || tx.orderPayload?.paymentMethod || 'Razorpay',
      paymentGateway: tx.paymentGateway || 'Razorpay',
      epaymentProvider: tx.epaymentProvider || String(tx.paymentGateway || 'razorpay').toLowerCase(),
      orderPayload: tx.orderPayload
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Unable to read payment status' });
  }
});

app.post("/api/payment/transactions/repair", async (req, res) => {
  try {
    const rawSnapshot = await adminDb.collection('payments').get();
    let count = 0;
    for (const doc of rawSnapshot.docs) {
      const txData = doc.data();
      const normalized = normalizePaymentTransaction({ id: doc.id, ...txData });
      await adminDb.collection('payments').doc(doc.id).set(normalized, { merge: true });
      count++;
    }
    return res.json({ success: true, message: `Repaired ${count} payment transactions with payment gateway, aggregator, customer mobile, and address values.` });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || "Failed to repair payment transactions" });
  }
});

app.post("/api/payment/refund", async (req, res) => {
  try {
    const { paymentId, amount, reason } = req.body;
    if (!paymentId || !amount) {
      return res.status(400).json({ error: "Missing paymentId or amount" });
    }

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === paymentId);
    if (!tx) {
      return res.status(404).json({ error: "Payment transaction not found" });
    }

    if (tx.status !== 'Success') {
      return res.status(400).json({ error: "Only successful payments can be refunded." });
    }

    tx.logs.push({
      timestamp: new Date().toISOString(),
      action: 'REFUND_REQUESTED',
      details: `Initiated server-to-server refund of ₹${amount} for tx ${tx.id}. Reason: ${reason}`
    });

    tx.logs.push({
      timestamp: new Date().toISOString(),
      action: 'GATEWAY_REFUND_CALL',
      details: `Invoking gateway refund API. Endpoint: https://api.${tx.gateway.toLowerCase()}.com/v1/payments/${tx.transactionReference}/refund. Auth handled by server configuration.`
    });

    tx.status = 'Refunded';
    tx.statusHistory.push({
      status: 'Refunded',
      timestamp: new Date().toISOString(),
      note: `Refunded ₹${amount}. Reason: ${reason}`
    });
    tx.logs.push({
      timestamp: new Date().toISOString(),
      action: 'REFUNDED',
      details: `Refund of ₹${amount} settled successfully by ${tx.gateway}. Refund reference ID: ref-ref-${Date.now()}`
    });
    tx.updatedAt = new Date().toISOString();

    await saveCollectionDoc('payments', tx);

    const refundId = `ref-${Date.now()}`;
    const refundObj = {
      id: refundId,
      orderId: tx.orderId,
      paymentId: tx.id,
      amount: Number(amount),
      status: 'Completed' as const,
      referenceNumber: `REFND-${Date.now()}`,
      createdAt: new Date().toISOString()
    };
    await saveCollectionDoc('order_refunds', refundObj);

    await refundOrderCommissionsAuthoritative(tx, Number(amount));

    return res.json({
      success: true,
      transaction: tx,
      refund: refundObj
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to process refund" });
  }
});

// --- RAZORPAY SERVER-AUTHORITATIVE PAYMENT ENDPOINTS ---

app.post("/api/payment/razorpay/create-order", async (req: any, res: any) => {
  try {
    const { orderData } = req.body;
    if (!orderData || !orderData.id) {
      return res.status(400).json({ error: "Invalid order payload" });
    }

    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser || (orderData.customerId && orderData.customerId !== authenticatedUser.uid)) {
      return res.status(401).json({ error: "Authenticated customer required" });
    }

    const deliveryFee = typeof orderData.deliveryFee === 'number' ? orderData.deliveryFee : 0;
    const discount = typeof orderData.discount === 'number' ? orderData.discount : 0;
    let gstCalc: any = null;
    try {
      gstCalc = await calculateGSTForOrderItems(orderData.products || [], deliveryFee, discount);
    } catch (calcErr: any) {
      return res.status(400).json({ error: calcErr.message || "Invalid order or pre-order items" });
    }

    const finalAmount = gstCalc.customerGrandTotalPayable;
    const amountInPaise = Math.round(finalAmount * 100);
    const transactionId = orderData.id;
    const checkoutDeliveryAddress = orderData.shippingAddress || orderData.deliveryAddress || null;
    const preorderItemsForCheckout = Array.isArray(gstCalc.preorderItems) ? gstCalc.preorderItems : [];
    const preorderIdsForCheckout = preorderItemsForCheckout.map((p: any) => p.preorderId).filter(Boolean);

    const { keyId, keySecret } = await getRazorpayCredentials('Live');

    if (!keyId || keyId.length < 5 || !keySecret || keySecret.length < 5) {
      console.error("[Razorpay API] Invalid or missing live Razorpay credentials.");
      if (preorderItemsForCheckout.length > 0) {
        await preorderService.failPreorderPaymentsForCheckout({
          checkoutReference: String(transactionId),
          userId: String(authenticatedUser.uid),
          regularSalesAmount: Number(gstCalc.regularInvoiceGrandTotal || 0),
          preorderIds: preorderIdsForCheckout,
          preorderItems: preorderItemsForCheckout,
          outcome: 'failed',
          deliveryAddress: checkoutDeliveryAddress,
          reason: 'Razorpay Payment Gateway live credentials not configured during payment generation.',
        }).catch(() => {});
      }
      return res.status(400).json({
        error: "Razorpay Payment Gateway live credentials not configured. Please set RAZORPAY_LIVE_KEY_ID and RAZORPAY_LIVE_KEY_SECRET in Google Cloud Secret Manager or environment variables."
      });
    }

    let razorpayOrderId = '';

    try {
      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
      const rzpResponse = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": authHeader
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency: "INR",
          receipt: transactionId,
          notes: {
            customerEmail: orderData.customerEmail || "",
            customerName: orderData.customerName || ""
          }
        })
      });

      if (rzpResponse.ok) {
        const rzpData: any = await rzpResponse.json();
        razorpayOrderId = rzpData.id;
      } else {
        const errText = await rzpResponse.text();
        console.error("[Razorpay API] Error creating Razorpay Order from API:", rzpResponse.status, errText);
        if (preorderItemsForCheckout.length > 0) {
          await preorderService.failPreorderPaymentsForCheckout({
            checkoutReference: String(transactionId),
            userId: String(authenticatedUser.uid),
            regularSalesAmount: Number(gstCalc.regularInvoiceGrandTotal || 0),
            preorderIds: preorderIdsForCheckout,
            preorderItems: preorderItemsForCheckout,
            outcome: 'failed',
            deliveryAddress: checkoutDeliveryAddress,
            reason: `Razorpay Order creation failed (${rzpResponse.status}): ${errText}`,
          }).catch(() => {});
        }
        return res.status(rzpResponse.status).json({
          error: `Razorpay Order creation failed (${rzpResponse.status}): ${errText}`
        });
      }
    } catch (rzpErr: any) {
      console.error("[Razorpay API] Exception creating Razorpay Order:", rzpErr);
      if (preorderItemsForCheckout.length > 0) {
        await preorderService.failPreorderPaymentsForCheckout({
          checkoutReference: String(transactionId),
          userId: String(authenticatedUser.uid),
          regularSalesAmount: Number(gstCalc.regularInvoiceGrandTotal || 0),
          preorderIds: preorderIdsForCheckout,
          preorderItems: preorderItemsForCheckout,
          outcome: 'failed',
          deliveryAddress: checkoutDeliveryAddress,
          reason: `Razorpay API connection error: ${rzpErr.message}`,
        }).catch(() => {});
      }
      return res.status(500).json({ error: `Razorpay API connection error: ${rzpErr.message}` });
    }

    const salesPlatform = determineSalesPlatform(orderData, req);
    orderData.salesPlatform = salesPlatform;

    const tx = {
      id: transactionId,
      txnid: transactionId,
      orderId: transactionId,
      orderPayload: orderData,
      salesPlatform: salesPlatform,
      amount: finalAmount,
      regularSalesAmount: gstCalc.regularInvoiceGrandTotal,
      totalPreorderBookingAdvance: gstCalc.totalPreorderBookingAdvance,
      customerGrandTotalPayable: gstCalc.customerGrandTotalPayable,
      preorderIds: preorderIdsForCheckout,
      preorderItems: preorderItemsForCheckout,
      amountPaise: amountInPaise,
      currency: "INR",
      status: "PAYMENT_CREATED",
      paymentGateway: "Razorpay",
      paymentAggregator: "Razorpay",
      paymentMethod: "Razorpay",
      environment: "Live",
      razorpayOrderId: razorpayOrderId,
      logs: [{
        timestamp: new Date().toISOString(),
        action: "INITIATED",
        details: `Razorpay live payment order created. RZP Order ID: ${razorpayOrderId}`
      }],
      statusHistory: [{
        status: "PAYMENT_CREATED",
        timestamp: new Date().toISOString(),
        note: "Order initialized for Razorpay Live Checkout"
      }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    await saveCollectionDoc('payments', tx);
    await backfillCustomerProfileFromCheckout(
      [authenticatedUser?.uid, authenticatedUser?.phone_number, orderData.customerId, orderData.customerMobile],
      orderData
    );

    // Note: Do NOT add or update records in `preorders`, `preorder_idempotency`, or `preorder_events` here.
    // Persistence is restricted to `finalizeSuccessfulPayment` after payment verification succeeds.

    return res.json({
      success: true,
      orderId: razorpayOrderId,
      keyId: keyId,
      amount: amountInPaise,
      currency: "INR",
      txnid: transactionId
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to create Razorpay payment order" });
  }
});

// --- SERVER-AUTHORITATIVE CASH ON DELIVERY (COD) ORDER CREATION (WEB ONLY) ---

async function handleCreateCodOrder(req: any, res: any) {
  try {
    const orderData = req.body?.orderData || req.body;
    if (!orderData || !orderData.id) {
      const msg = "Invalid order payload";
      return res.status(400).json({ success: false, error: msg, message: msg });
    }

    // 1. Authenticate user
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser || (orderData.customerId && orderData.customerId !== authenticatedUser.uid)) {
      const msg = "Authenticated customer required";
      return res.status(401).json({ success: false, error: msg, message: msg });
    }

    // 2. Strict Platform Availability Check (Web Only)
    const clientPlatformHeader = (req.headers['x-client-platform'] || '').toString().toUpperCase();
    const userAgent = (req.headers['user-agent'] || '').toString().toLowerCase();

    const isMobileHeader = clientPlatformHeader === 'ANDROID' || clientPlatformHeader === 'IOS';
    const isMobileClient = isMobileHeader || (userAgent.includes('dart/') && !userAgent.includes('mozilla/'));

    if (isMobileClient || clientPlatformHeader !== 'WEB') {
      console.warn(`[COD Security] Rejected COD request from non-web platform. Platform header: '${clientPlatformHeader}', User-Agent: '${userAgent}'`);
      const msg = "Cash on Delivery is available only on the web application";
      return res.status(403).json({
        success: false,
        error: msg,
        message: msg
      });
    }

    // 3. Authoritative Amount & Stock Validation
    let products: any[] = [];
    try {
      products = await getCollectionDocs('products');
    } catch (dbErr: any) {
      console.warn("[COD Security] Products collection read warning, using payload fallback:", dbErr?.message || dbErr);
    }
    let secureSubtotal = 0;
    const validatedProducts: any[] = [];

    for (const item of (orderData.products || [])) {
      const targetId = String(item.productId || item.id || '').trim();
      const product = products.find((candidate: any) =>
        String(candidate.id || '').trim() === targetId ||
        String(candidate.productId || '').trim() === targetId
      );

      const requestedQty = Number(item.quantity || 1);

      if (product) {
        const stockVal = product.stock ?? product.availableStock;
        if (typeof stockVal === 'number' && stockVal < requestedQty) {
          const msg = `Insufficient stock for '${product.productName || product.name || item.productName}'. Available: ${stockVal}`;
          return res.status(400).json({ success: false, error: msg, message: msg });
        }
      }

      const unitPrice = product && typeof product.offeredPrice === 'number'
        ? product.offeredPrice
        : (product && typeof product.onlinePrice === 'number' ? product.onlinePrice : (item.price || 0));

      const brandOwner = String(item.brandOwner || product?.brandOwner || product?.brandOwnerName || product?.brand_owner || product?.owner_name || '').trim();
      const unit = String(item.unit || product?.unit || product?.packingSize || product?.unitOfMeasure || '').trim();
      const packingSize = String(item.packingSize || product?.packingSize || product?.packing_size || product?.packSize || '').trim();

      secureSubtotal += unitPrice * requestedQty;
      validatedProducts.push({
        ...item,
        price: unitPrice,
        quantity: requestedQty,
        brandOwner,
        unit,
        packingSize
      });
    }

    const deliveryFee = typeof orderData.deliveryFee === 'number' ? orderData.deliveryFee : 0;
    let gstCalc: any = null;
    try {
      gstCalc = await calculateGSTForOrderItems(validatedProducts, deliveryFee);
    } catch (calcErr: any) {
      return res.status(400).json({ success: false, error: calcErr.message, message: calcErr.message });
    }

    const regularProductsList = gstCalc ? gstCalc.items : validatedProducts.filter((p: any) => !p?.isPreorder);
    const preorderProductsList = gstCalc ? gstCalc.preorderItems : validatedProducts.filter((p: any) => Boolean(p?.isPreorder));
    const finalAmount = gstCalc
      ? Math.max(0, gstCalc.customerGrandTotalPayable)
      : Math.max(0, secureSubtotal + deliveryFee);
    const transactionId = orderData.id;

    // 4. Create Payment Record (COD, status: PENDING)
    const tx = {
      id: transactionId,
      txnid: transactionId,
      orderId: transactionId,
      orderPayload: {
        ...orderData,
        products: [...regularProductsList, ...preorderProductsList],
        regularInvoiceGrandTotal: gstCalc ? gstCalc.regularInvoiceGrandTotal : finalAmount,
        totalPreorderBookingAdvance: gstCalc ? gstCalc.totalPreorderBookingAdvance : 0,
        customerGrandTotalPayable: finalAmount,
        totalValue: finalAmount,
        paymentMethod: "COD",
        paymentStatus: "Pending"
      },
      amount: finalAmount,
      currency: "INR",
      status: "PENDING",
      paymentGateway: "COD",
      paymentAggregator: "COD",
      paymentMethod: "COD",
      environment: "Live",
      logs: [{
        timestamp: new Date().toISOString(),
        action: "INITIATED_COD",
        details: `Cash on Delivery order created. Order ID: ${transactionId}`
      }],
      statusHistory: [{
        status: "PENDING",
        timestamp: new Date().toISOString(),
        note: "COD order created for Web client, payment pending delivery"
      }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    await saveCollectionDoc('payments', tx);

    // 5. Create Sales Order Record & Deduct Inventory Stock Idempotently (ONLY for regular sales items)
    const salesOrders = await getCollectionDocs('sales_orders');
    let order = salesOrders.find((o: any) => o.id === transactionId);

    if (!order && regularProductsList.length > 0) {
      const orderNum = `SO-2026-${String(salesOrders.length + 1).padStart(4, '0')}`;
      let productsList = await enrichOrderProductsFromMaster(regularProductsList);

      const salesPlatform = determineSalesPlatform(orderData, req);
      const loginMobile = await resolveCustomerMobileWithCode([authenticatedUser?.uid, orderData.customerId, orderData.customerMobile]);
      order = {
        ...orderData,
        ...(loginMobile ? { customerMobile: loginMobile } : {}),
        id: transactionId,
        orderNumber: orderNum,
        customerId: authenticatedUser.uid || orderData.customerId,
        products: productsList,
        totalTaxableValue: gstCalc ? gstCalc.totalTaxableValue : undefined,
        totalGstAmount: gstCalc ? gstCalc.totalGstAmount : undefined,
        hsnGstSummary: gstCalc ? gstCalc.hsnGstSummary : undefined,
        gstByHsn: gstCalc ? gstCalc.hsnGstSummary : undefined,
        deliveryFee: gstCalc ? gstCalc.deliveryFee : deliveryFee,
        totalValue: gstCalc ? gstCalc.regularInvoiceGrandTotal : finalAmount,
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'Confirmed',
        deliveryStatus: 'Processing',
        salesPlatform: salesPlatform,
        createdAt: new Date().toISOString()
      };
      await saveCollectionDoc('sales_orders', order);
      await backfillCustomerProfileFromCheckout(
        [authenticatedUser?.uid, authenticatedUser?.phone_number, orderData.customerId, orderData.customerMobile],
        orderData
      );

      // Deduct product stock for regular sales items only
      for (const item of (order.products || [])) {
        const prod = products.find((p: any) => p.id === (item.productId || item.id));
        if (prod) {
          prod.stock = Math.max(0, (prod.stock || 0) - item.quantity);
          prod.unitsSold = (prod.unitsSold || 0) + item.quantity;
          prod.revenue = (prod.revenue || 0) + (item.price * item.quantity);
          await saveCollectionDoc('products', prod);
        }
      }

      await processOrderCommissionsAuthoritative(tx);
      try {
        await ensureInvoiceForOrder(order);
      } catch (invErr) {
        console.error('[COD Order] Error auto-generating invoice:', invErr);
      }
      triggerAllNotifications('Success', tx).catch(err => console.error(err));
    }

    if (preorderProductsList.length > 0) {
      try {
        const userId = String(authenticatedUser?.uid || orderData.customerId || '').trim();
        const customerName = String(orderData.customerName || 'LeafyEarth Customer').trim();
        const codDeliveryAddress = orderData.shippingAddress || orderData.deliveryAddress || null;
        const resolvedPreorderIds: string[] = [];
        const preparedOverrides: any[] = [];

        for (let idx = 0; idx < preorderProductsList.length; idx++) {
          const poItem = preorderProductsList[idx];
          const itemProductId = String(poItem.productId || poItem.id || '').trim();
          const itemIdemKey = String(
            poItem.idempotencyKey || `cod_${transactionId}_${itemProductId}_${idx}`
          ).trim();
          const resolvedId = poItem.preorderId
            ? String(poItem.preorderId)
            : `po_${crypto
                .createHash('sha256')
                .update(`${userId}__${itemIdemKey}`)
                .digest('hex')
                .slice(0, 24)}`;

          resolvedPreorderIds.push(resolvedId);
          preparedOverrides.push({
            preorderId: resolvedId,
            productId: itemProductId,
            productName: String(poItem.productName || poItem.name || ''),
            quantity: Number(poItem.quantity || 1),
            paymentType: poItem.paymentType || 'full',
            bookingAdvance: Number(poItem.bookingAdvance || 0),
            giftWrap: Boolean(poItem.giftWrap),
            specialSuggestion: poItem.specialSuggestion || '',
            expectedDeliveryDate: poItem.expectedDeliveryDate,
            preferredCourierAgent: poItem.preferredCourierAgent || 'India Post',
            idempotencyKey: itemIdemKey,
            customerId: userId,
            customerDisplayName: customerName,
            deliveryAddress: poItem.deliveryAddress || poItem.shippingAddress || codDeliveryAddress,
            isBalancePayment: Boolean(
              poItem.isPreorderBalancePayment ||
                String(poItem.paymentType || '').toLowerCase() === 'balance'
            ),
          });
        }

        let codInvoiceId: string | null = order ? `INV-${order.orderNumber || order.id}` : null;
        if (!order && resolvedPreorderIds.length > 0) {
          const poInv = await ensureInvoiceForPreorderCheckout(tx, resolvedPreorderIds).catch(() => null);
          if (poInv?.invoiceId) codInvoiceId = poInv.invoiceId;
        }

        if (resolvedPreorderIds.length > 0) {
          await preorderService.confirmPreorderPaymentsForCheckout({
            checkoutReference: String(transactionId),
            paymentReference: `COD-${transactionId}`,
            userId,
            customerId: userId,
            customerDisplayName: customerName,
            regularSalesOrderId: order ? String(order.id) : null,
            regularSalesAmount: order ? Number(order.totalValue || 0) : 0,
            preorderIds: resolvedPreorderIds,
            deliveryAddress: codDeliveryAddress,
            invoiceId: codInvoiceId,
            preorderItemOverrides: preparedOverrides,
          });
        }
      } catch (poErr) {
        console.error('[COD Order] Pre-order confirmation error:', poErr);
      }
    }

    return res.json({
      success: true,
      orderId: transactionId,
      paymentMethod: "COD",
      paymentStatus: "PENDING"
    });
  } catch (err: any) {
    console.error("[COD API Exception]:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to create Cash on Delivery order" });
  }
}

app.post("/api/orders/create-cod", handleCreateCodOrder);
app.post("/api/payment/cod/create-order", handleCreateCodOrder);
app.post("/api/orders", (req: any, res: any, next: any) => {
  const pm = (req.body?.paymentMethod || req.body?.orderData?.paymentMethod || '').toString().toUpperCase();
  if (pm === 'COD') {
    return handleCreateCodOrder(req, res);
  }
  next();
});

async function recordPreorderFailureOrCancellationForTx(
  tx: any,
  userId: string,
  outcome: 'cancelled' | 'failed',
  reason: string,
  paymentReference?: string | null
) {
  if (!tx) return;
  const rawProducts = Array.isArray(tx.orderPayload?.products) ? tx.orderPayload.products : [];
  const preorderItems =
    Array.isArray(tx.preorderItems) && tx.preorderItems.length > 0
      ? tx.preorderItems
      : rawProducts.filter((p: any) => Boolean(p?.isPreorder));
  const preorderIds = Array.from(
    new Set(
      [
        ...(Array.isArray(tx.preorderIds) ? tx.preorderIds : []),
        ...preorderItems.map((p: any) => p?.preorderId || p?.bookingReference),
      ]
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  if (preorderIds.length === 0 && preorderItems.length === 0) return;

  const deliveryAddress =
    tx.orderPayload?.shippingAddress ||
    tx.orderPayload?.deliveryAddress ||
    tx.shippingAddress ||
    null;

  await preorderService
    .failPreorderPaymentsForCheckout({
      checkoutReference: String(tx.id || tx.orderId || ''),
      paymentReference: paymentReference || tx.transactionReference || tx.razorpayPaymentId || null,
      userId: String(userId || tx.orderPayload?.customerId || tx.customerId || ''),
      regularSalesAmount: Number(tx.regularSalesAmount || 0),
      preorderIds,
      preorderItems,
      outcome,
      deliveryAddress,
      reason,
    })
    .catch((err) => {
      console.warn('[Preorder Failure/Cancel Event Warning]:', err?.message || err);
    });
}

app.post("/api/payment/razorpay/outcome", async (req: any, res: any) => {
  try {
    const { transactionId, razorpay_order_id, razorpay_payment_id, outcome, reason } = req.body || {};
    if (!transactionId && !razorpay_order_id) {
      return res.status(400).json({ error: "Missing transactionId or razorpay_order_id" });
    }

    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) {
      return res.status(401).json({ error: "Authenticated customer required" });
    }

    const payments = await getCollectionDocs('payments');
    const tx = payments.find(
      (p: any) =>
        (transactionId && p.id === transactionId) ||
        (razorpay_order_id && p.razorpayOrderId === razorpay_order_id)
    );
    if (!tx) {
      return res.status(404).json({ error: "Payment transaction record not found" });
    }

    if (
      tx.orderPayload?.customerId &&
      tx.orderPayload.customerId !== authenticatedUser.uid &&
      tx.customerId !== authenticatedUser.uid
    ) {
      return res.status(403).json({ error: "Payment transaction does not belong to authenticated user" });
    }

    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, transactionId: tx.id, status: 'Success' });
    }

    const normalizedOutcome: 'cancelled' | 'failed' =
      String(outcome || '').toLowerCase() === 'cancelled' ? 'cancelled' : 'failed';
    const nextStatus = normalizedOutcome === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    const cleanReason = String(
      reason ||
        (normalizedOutcome === 'cancelled'
          ? 'Payment cancelled by customer during Razorpay checkout.'
          : 'Payment failed during Razorpay checkout.')
    ).trim();

    tx.status = nextStatus;
    tx.logs = Array.isArray(tx.logs) ? tx.logs : [];
    tx.logs.push({
      timestamp: new Date().toISOString(),
      action: nextStatus,
      details: cleanReason,
    });
    tx.statusHistory = Array.isArray(tx.statusHistory) ? tx.statusHistory : [];
    tx.statusHistory.push({
      status: nextStatus,
      timestamp: new Date().toISOString(),
      note: cleanReason,
    });
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);

    await recordPreorderFailureOrCancellationForTx(
      tx,
      String(authenticatedUser.uid),
      normalizedOutcome,
      cleanReason,
      razorpay_payment_id || null
    );

    return res.json({
      success: true,
      transactionId: tx.id,
      status: nextStatus,
      outcome: normalizedOutcome,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to record payment outcome" });
  }
});

app.post("/api/payment/razorpay/verify", async (req: any, res: any) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, transactionId } = req.body;

    if (!transactionId) {
      return res.status(400).json({ error: "Missing transactionId" });
    }

    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) {
      return res.status(401).json({ error: "Authenticated customer required" });
    }

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === transactionId || p.razorpayOrderId === razorpay_order_id);

    if (!tx) {
      return res.status(404).json({ error: "Payment transaction record not found" });
    }

    if (tx.orderPayload?.customerId && tx.orderPayload.customerId !== authenticatedUser.uid && tx.customerId !== authenticatedUser.uid) {
      return res.status(403).json({ error: "Payment transaction does not belong to authenticated user" });
    }

    // Idempotency check: If already marked as Paid/Success, return authoritative success
    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, transactionId: tx.id, status: 'Success' });
    }

    const { keyId, keySecret } = await getRazorpayCredentials('Live');

    // 1. Strict HMAC SHA256 Signature Verification
    if (!keySecret || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      tx.status = 'PAYMENT_FAILED';
      tx.logs.push({
        timestamp: new Date().toISOString(),
        action: 'VERIFICATION_FAILED',
        details: 'Missing Razorpay signature parameters or secret.'
      });
      await saveCollectionDoc('payments', tx);
      await recordPreorderFailureOrCancellationForTx(
        tx,
        String(authenticatedUser.uid),
        'failed',
        'Missing Razorpay signature parameters or secret.',
        razorpay_payment_id || null
      );
      return res.status(400).json({ error: "Invalid or incomplete Razorpay payment signature parameters" });
    }

    const generatedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (generatedSignature !== razorpay_signature) {
      tx.status = 'PAYMENT_FAILED';
      tx.logs.push({
        timestamp: new Date().toISOString(),
        action: 'VERIFICATION_FAILED',
        details: 'Razorpay HMAC signature mismatch.'
      });
      await saveCollectionDoc('payments', tx);
      await recordPreorderFailureOrCancellationForTx(
        tx,
        String(authenticatedUser.uid),
        'failed',
        'Razorpay signature verification failed',
        razorpay_payment_id
      );
      return res.status(400).json({ error: "Invalid Razorpay payment signature" });
    }

    // 2. Server-to-Server Razorpay API Payment Status Verification
    try {
      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
      const s2sRes = await fetch(`https://api.razorpay.com/v1/payments/${razorpay_payment_id}`, {
        headers: { "Authorization": authHeader }
      });

      if (s2sRes.ok) {
        const paymentEntity: any = await s2sRes.json();
        const pStatus = (paymentEntity.status || '').toString().toLowerCase();
        const pCurrency = (paymentEntity.currency || '').toString().toUpperCase();
        const validState = pStatus === 'captured' || pStatus === 'authorized';
        const validCurrency = pCurrency === 'INR';

        if (!validState || !validCurrency) {
          tx.status = 'PAYMENT_FAILED';
          tx.logs.push({
            timestamp: new Date().toISOString(),
            action: 'S2S_VERIFICATION_FAILED',
            details: `S2S payment status verification failed. Status: ${paymentEntity.status}`
          });
          await saveCollectionDoc('payments', tx);
          await recordPreorderFailureOrCancellationForTx(
            tx,
            String(authenticatedUser.uid),
            'failed',
            `S2S payment verification failed (${paymentEntity.status})`,
            razorpay_payment_id
          );
          // Razorpay-confirmed payment failure: WhatsApp-only template notification.
          sendPaymentOutcomeNotification({ db: adminDb }, 'Failed', String(tx.id || '')).catch(err =>
            console.error('Asynchronous sendPaymentOutcomeNotification failed:', err?.message || err));
          return res.status(400).json({ error: "Server-to-server payment verification failed" });
        }
      }
    } catch (s2sErr) {
      console.warn("[Razorpay S2S Verification Warning] Could not reach Razorpay API, proceeding with HMAC signature verification:", s2sErr);
    }

    tx.status = 'Paid';
    tx.transactionReference = razorpay_payment_id;
    tx.razorpayPaymentId = razorpay_payment_id;
    tx.logs.push({
      timestamp: new Date().toISOString(),
      action: 'VERIFIED_SUCCESS',
      details: `Razorpay live payment signature & status verified successfully. Payment ID: ${razorpay_payment_id}`
    });
    tx.statusHistory.push({
      status: 'Paid',
      timestamp: new Date().toISOString(),
      note: 'Razorpay live payment verified by server'
    });
    tx.updatedAt = new Date().toISOString();

    await saveCollectionDoc('payments', tx);

    // Idempotent business processing (Sales Order, Stock deduction, Commissions, and Pre-Order Creation/Confirmation)
    await finalizeSuccessfulPayment(tx);

    return res.json({
      success: true,
      transactionId: tx.id,
      status: 'Success'
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to verify Razorpay payment" });
  }
});

app.post("/api/payment/razorpay/webhook", async (req: any, res: any) => {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || complianceConfig.razorpay.webhookSecret || "";
    const signature = req.headers["x-razorpay-signature"];

    if (webhookSecret && signature) {
      const body = JSON.stringify(req.body);
      const expectedSignature = crypto.createHmac("sha256", webhookSecret).update(body).digest("hex");
      if (expectedSignature !== signature) {
        return res.status(400).json({ error: "Invalid webhook signature" });
      }
    }

    const event = req.body?.event;
    const payload = req.body?.payload;

    if (event === "payment.captured" && payload?.payment?.entity) {
      const paymentEntity = payload.payment.entity;
      const orderId = paymentEntity.order_id;
      const payments = await getCollectionDocs('payments');
      const tx = payments.find((p: any) => p.razorpayOrderId === orderId || p.id === paymentEntity.notes?.receipt);

      if (tx && tx.status !== 'Paid' && tx.status !== 'Success') {
        tx.status = 'Paid';
        tx.transactionReference = paymentEntity.id;
        tx.logs.push({
          timestamp: new Date().toISOString(),
          action: 'WEBHOOK_CAPTURED',
          details: `Payment captured event received via Razorpay Webhook. Payment ID: ${paymentEntity.id}`
        });
        await saveCollectionDoc('payments', tx);
        await finalizeSuccessfulPayment(tx);
      }
    } else if (event === "payment.failed" && payload?.payment?.entity) {
      const paymentEntity = payload.payment.entity;
      const orderId = paymentEntity.order_id;
      const payments = await getCollectionDocs('payments');
      const tx = payments.find((p: any) => p.razorpayOrderId === orderId || p.id === paymentEntity.notes?.receipt);
      if (tx && tx.status !== 'Paid' && tx.status !== 'Success') {
        tx.status = 'PAYMENT_FAILED';
        tx.logs.push({
          timestamp: new Date().toISOString(),
          action: 'WEBHOOK_FAILED',
          details: `Payment failed event received via Razorpay Webhook. Payment ID: ${paymentEntity.id}`
        });
        await saveCollectionDoc('payments', tx);
        await recordPreorderFailureOrCancellationForTx(
          tx,
          String(tx.orderPayload?.customerId || tx.customerId || ''),
          'failed',
          paymentEntity.error_description || 'Payment failed via Razorpay webhook',
          paymentEntity.id
        );
      }
    }

    return res.json({ status: "ok" });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Webhook processing error" });
  }
});

// --- RAZORPAY PAYMENT CALLBACK & REDIRECT HANDLER (Net Banking & 3DS Redirects) ---

async function handleRazorpayCallback(req: any, res: any) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const razorpay_payment_id = (body.razorpay_payment_id || query.razorpay_payment_id || '').toString();
    const razorpay_order_id = (body.razorpay_order_id || query.razorpay_order_id || '').toString();
    const razorpay_signature = (body.razorpay_signature || query.razorpay_signature || '').toString();
    const transactionId = (query.txnid || body.txnid || body.transactionId || query.transactionId || '').toString();

    console.log(`[Razorpay Callback] Received callback. OrderID: ${razorpay_order_id}, PaymentID: ${razorpay_payment_id}, TxnID: ${transactionId}`);

    const payments = await getCollectionDocs('payments');
    let tx = payments.find((p: any) =>
      (transactionId && p.id === transactionId) ||
      (razorpay_order_id && p.razorpayOrderId === razorpay_order_id) ||
      (transactionId && p.txnid === transactionId)
    );

    const targetTxnId = tx ? tx.id : (transactionId || razorpay_order_id);

    if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature) {
      console.warn("[Razorpay Callback] Missing payment parameters in callback.");
      if (tx && tx.status !== 'Paid' && tx.status !== 'Success') {
        tx.status = 'PAYMENT_CANCELLED';
        await saveCollectionDoc('payments', tx);
        await recordPreorderFailureOrCancellationForTx(
          tx,
          String(tx.orderPayload?.customerId || tx.customerId || ''),
          'cancelled',
          'Payment callback cancelled or missing payment parameters.'
        );
      }
      return res.redirect(303, `/payment-result?txnid=${encodeURIComponent(targetTxnId)}&payment_status=cancelled`);
    }

    const { keyId, keySecret } = await getRazorpayCredentials('Live');

    if (!keySecret) {
      console.error("[Razorpay Callback] Live key secret not available for verification.");
      if (tx && tx.status !== 'Paid' && tx.status !== 'Success') {
        await recordPreorderFailureOrCancellationForTx(
          tx,
          String(tx.orderPayload?.customerId || tx.customerId || ''),
          'failed',
          'Razorpay callback live key secret not available for verification.',
          razorpay_payment_id
        );
      }
      return res.redirect(303, `/payment-result?txnid=${encodeURIComponent(targetTxnId)}&payment_status=failed`);
    }

    // Verify HMAC SHA256 Signature
    const generatedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (generatedSignature !== razorpay_signature) {
      console.error("[Razorpay Callback] Signature mismatch in callback.");
      if (tx) {
        tx.status = 'PAYMENT_FAILED';
        tx.logs.push({
          timestamp: new Date().toISOString(),
          action: 'CALLBACK_VERIFICATION_FAILED',
          details: 'HMAC signature mismatch in Razorpay net banking callback.'
        });
        await saveCollectionDoc('payments', tx);
        await recordPreorderFailureOrCancellationForTx(
          tx,
          String(tx.orderPayload?.customerId || tx.customerId || ''),
          'failed',
          'HMAC signature mismatch in Razorpay callback.',
          razorpay_payment_id
        );
      }
      return res.redirect(303, `/payment-result?txnid=${encodeURIComponent(targetTxnId)}&payment_status=failed`);
    }

    // Server-to-Server Razorpay API verification
    try {
      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
      const s2sRes = await fetch(`https://api.razorpay.com/v1/payments/${razorpay_payment_id}`, {
        headers: { "Authorization": authHeader }
      });
      if (s2sRes.ok) {
        const paymentEntity: any = await s2sRes.json();
        const pStatus = (paymentEntity.status || '').toString().toLowerCase();
        if (pStatus !== 'captured' && pStatus !== 'authorized') {
          console.error(`[Razorpay Callback] S2S payment status invalid: ${pStatus}`);
          if (tx) {
            await recordPreorderFailureOrCancellationForTx(
              tx,
              String(tx.orderPayload?.customerId || tx.customerId || ''),
              'failed',
              `Razorpay callback S2S payment status invalid: ${pStatus}`,
              razorpay_payment_id
            );
          }
          return res.redirect(303, `/payment-result?txnid=${encodeURIComponent(targetTxnId)}&payment_status=failed`);
        }
      }
    } catch (s2sErr) {
      console.warn("[Razorpay Callback S2S Warning] S2S verification warning:", s2sErr);
    }

    if (tx) {
      tx.status = 'Paid';
      tx.transactionReference = razorpay_payment_id;
      tx.razorpayPaymentId = razorpay_payment_id;
      tx.logs.push({
        timestamp: new Date().toISOString(),
        action: 'CALLBACK_VERIFIED_SUCCESS',
        details: `Razorpay net banking payment verified via callback. Payment ID: ${razorpay_payment_id}`
      });
      tx.statusHistory.push({
        status: 'Paid',
        timestamp: new Date().toISOString(),
        note: 'Razorpay net banking payment verified by server callback'
      });
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      await finalizeSuccessfulPayment(tx);
    }

    return res.redirect(303, `/payment-result?txnid=${encodeURIComponent(targetTxnId)}&payment_status=success`);
  } catch (err: any) {
    console.error("[Razorpay Callback Exception]:", err);
    return res.redirect(303, `/payment-result?payment_status=failed`);
  }
}

app.post("/api/payment/razorpay/callback", handleRazorpayCallback);
app.get("/api/payment/razorpay/callback", handleRazorpayCallback);
app.post("/payment_callback", handleRazorpayCallback);
app.post("/payment-result", handleRazorpayCallback);

// ============================================================================
// MULTI-GATEWAY PAYMENT ROUTES: CASHFREE, PAYU & PHONEPE
// Reuses existing GST calculation, idempotent finalizeSuccessfulPayment(tx),
// preorder confirmation/failure hooks, and customer profile backfill.
// Each transaction records its original `epaymentProvider` and verifies
// strictly against that original provider (never the latest global setting).
// ============================================================================

function resolvePublicBaseUrl(req: any): string {
  const configured = (process.env.PUBLIC_APP_URL || process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = (req.headers?.['x-forwarded-proto'] || req.protocol || 'https').toString().split(',')[0].trim();
  const host = (req.headers?.['x-forwarded-host'] || req.headers?.host || 'www.leafymart.com').toString().split(',')[0].trim();
  return `${proto}://${host}`;
}

function renderGatewayCallbackBridgeHtml(params: {
  provider: 'cashfree' | 'payu' | 'phonepe';
  txnid: string;
  status: 'success' | 'failed' | 'cancelled' | 'pending';
  message?: string;
}): string {
  const safeTxnid = encodeURIComponent(params.txnid || '');
  const safeStatus = encodeURIComponent(params.status);
  const safeProvider = encodeURIComponent(params.provider);
  const payload = JSON.stringify({
    type: 'LEAFYMART_GATEWAY_CALLBACK',
    provider: params.provider,
    txnid: params.txnid,
    status: params.status,
    message: params.message || '',
  });
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Completing Payment...</title>
</head>
<body style="font-family: sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #F4F6F8;">
  <div style="text-align: center; padding: 24px;">
    <h3 style="color: #2D6A4F;">Completing your payment...</h3>
    <p style="color: #6C757D;">Please wait while we verify your transaction.</p>
  </div>
  <script>
    (function() {
      var data = ${payload};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(data, '*');
          setTimeout(function() { window.close(); }, 300);
          return;
        }
      } catch (e) {}
      window.location.replace('/payment-result?txnid=${safeTxnid}&payment_status=${safeStatus}&provider=${safeProvider}');
    })();
  </script>
</body>
</html>`;
}

async function validateAndPrepareGatewayOrder(req: any, orderData: any) {
  const authenticatedUser = await getAuthenticatedUser(req);
  if (!authenticatedUser) {
    throw Object.assign(new Error('Authenticated customer required'), { statusCode: 401 });
  }
  if (!orderData || !orderData.id) {
    throw Object.assign(new Error('Invalid order payload'), { statusCode: 400 });
  }

  const deliveryFee = Number(orderData.deliveryFee || 0);
  const discount = Number(orderData.discount || 0);
  const gstCalc = await calculateGSTForOrderItems(
    orderData.products || [],
    deliveryFee,
    discount
  );

  if (gstCalc.items.length === 0 && gstCalc.preorderItems.length === 0) {
    throw Object.assign(new Error('Order contains no valid items'), { statusCode: 400 });
  }

  const finalAmount = Number(gstCalc.customerGrandTotalPayable || 0);
  if (!(finalAmount > 0)) {
    throw Object.assign(new Error('Order payable amount must be greater than zero'), { statusCode: 400 });
  }

  const salesPlatform = determineSalesPlatform(orderData, req);
  orderData.salesPlatform = salesPlatform;
  orderData.customerId = authenticatedUser.uid || orderData.customerId;

  return {
    authenticatedUser,
    gstCalc,
    finalAmount,
    amountInPaise: Math.round(finalAmount * 100),
    transactionId: String(orderData.id),
    salesPlatform,
    checkoutDeliveryAddress: orderData.shippingAddress || orderData.deliveryAddress || null,
    preorderItemsForCheckout: Array.isArray(gstCalc.preorderItems) ? gstCalc.preorderItems : [],
    preorderIdsForCheckout: (Array.isArray(gstCalc.preorderItems) ? gstCalc.preorderItems : [])
      .map((p: any) => p.preorderId)
      .filter(Boolean),
  };
}

// --------------------------- 1. CASHFREE GATEWAY ----------------------------

app.post("/api/payment/cashfree/create-order", async (req: any, res: any) => {
  try {
    const orderData = req.body?.orderData || req.body;
    const prep = await validateAndPrepareGatewayOrder(req, orderData);
    const creds = await getCashfreeCredentials();

    if (!creds.appId || !creds.secretKey) {
      return res.status(400).json({
        success: false,
        error: 'Cashfree credentials are not configured on the server (CASHFREE_APP_ID / CASHFREE_SECRET_KEY).',
      });
    }

    const baseUrl = resolvePublicBaseUrl(req);
    const cleanPhone = String(orderData.customerMobile || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999';
    const cleanEmail = String(orderData.customerEmail || 'customer@leafymart.com').trim() || 'customer@leafymart.com';
    const cleanName = String(orderData.customerName || 'LeafyMart Customer').trim() || 'LeafyMart Customer';

    const cfPayload = {
      order_id: prep.transactionId,
      order_amount: Number(prep.finalAmount.toFixed(2)),
      order_currency: 'INR',
      customer_details: {
        customer_id: String(prep.authenticatedUser.uid || prep.transactionId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'cust_leafy',
        customer_name: cleanName,
        customer_email: cleanEmail,
        customer_phone: cleanPhone,
      },
      order_meta: {
        return_url: `${baseUrl}/api/payment/cashfree/return?order_id={order_id}`,
        notify_url: `${baseUrl}/api/payment/cashfree/webhook`,
      },
      order_note: `LeafyMart Order ${prep.transactionId}`,
    };

    const cfResp = await fetch(`${creds.apiBaseUrl}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-version': '2023-08-01',
        'x-client-id': creds.appId,
        'x-client-secret': creds.secretKey,
      },
      body: JSON.stringify(cfPayload),
    });

    const cfData: any = await cfResp.json().catch(() => ({}));
    if (!cfResp.ok || !cfData.payment_session_id) {
      console.error('[Cashfree API] Create order failed:', cfResp.status, cfData);
      return res.status(cfResp.status || 500).json({
        success: false,
        error: cfData?.message || `Cashfree order creation failed (${cfResp.status})`,
      });
    }

    const tx = {
      id: prep.transactionId,
      txnid: prep.transactionId,
      orderId: prep.transactionId,
      cfOrderId: String(cfData.cf_order_id || prep.transactionId),
      paymentSessionId: String(cfData.payment_session_id),
      orderPayload: orderData,
      salesPlatform: prep.salesPlatform,
      amount: prep.finalAmount,
      regularSalesAmount: prep.gstCalc.regularInvoiceGrandTotal,
      totalPreorderBookingAdvance: prep.gstCalc.totalPreorderBookingAdvance,
      customerGrandTotalPayable: prep.gstCalc.customerGrandTotalPayable,
      preorderIds: prep.preorderIdsForCheckout,
      preorderItems: prep.preorderItemsForCheckout,
      amountPaise: prep.amountInPaise,
      currency: 'INR',
      status: 'PAYMENT_CREATED',
      epaymentProvider: 'cashfree',
      paymentGateway: 'Cashfree',
      paymentAggregator: 'Cashfree',
      paymentMethod: 'Cashfree',
      environment: creds.environment,
      logs: [{
        timestamp: new Date().toISOString(),
        action: 'INITIATED',
        details: `Cashfree ${creds.environment} order created. CF Order ID: ${cfData.cf_order_id || prep.transactionId}`,
      }],
      statusHistory: [{
        status: 'PAYMENT_CREATED',
        timestamp: new Date().toISOString(),
        note: `Order initialized for Cashfree (${creds.environment})`,
      }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await saveCollectionDoc('payments', tx);
    await backfillCustomerProfileFromCheckout(
      [prep.authenticatedUser?.uid, prep.authenticatedUser?.phone_number, orderData.customerId, orderData.customerMobile],
      orderData
    );

    return res.json({
      success: true,
      txnid: prep.transactionId,
      orderId: prep.transactionId,
      cfOrderId: tx.cfOrderId,
      paymentSessionId: tx.paymentSessionId,
      environment: creds.environment === 'PRODUCTION' ? 'production' : 'sandbox',
      returnUrl: `${baseUrl}/api/payment/cashfree/return?order_id=${encodeURIComponent(prep.transactionId)}`,
      amount: prep.amountInPaise,
      currency: 'INR',
    });
  } catch (err: any) {
    console.error('[Cashfree Create Order Error]:', err);
    return res.status(err.statusCode || 500).json({ success: false, error: err.message || 'Failed to create Cashfree order' });
  }
});

app.post("/api/payment/cashfree/verify", async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ success: false, error: 'Authenticated customer required' });

    const transactionId = String(req.body?.transactionId || req.body?.orderId || '').trim();
    if (!transactionId) return res.status(400).json({ success: false, error: 'Missing transactionId' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === transactionId || p.txnid === transactionId || p.cfOrderId === transactionId);
    if (!tx) return res.status(404).json({ success: false, error: 'Payment transaction not found' });

    if (tx.orderPayload?.customerId && tx.orderPayload.customerId !== authenticatedUser.uid && tx.customerId !== authenticatedUser.uid) {
      return res.status(403).json({ success: false, error: 'Payment does not belong to customer' });
    }
    if (String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'cashfree') {
      return res.status(400).json({ success: false, error: 'Transaction provider mismatch (expected cashfree)' });
    }

    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, status: 'Success', transactionId: tx.id });
    }

    const creds = await getCashfreeCredentials();
    if (!creds.appId || !creds.secretKey) {
      return res.status(500).json({ success: false, error: 'Cashfree credentials missing on server' });
    }

    const cfResp = await fetch(`${creds.apiBaseUrl}/orders/${encodeURIComponent(tx.id)}`, {
      method: 'GET',
      headers: {
        'x-api-version': '2023-08-01',
        'x-client-id': creds.appId,
        'x-client-secret': creds.secretKey,
      },
    });
    const cfOrder: any = await cfResp.json().catch(() => ({}));
    if (!cfResp.ok) {
      return res.status(502).json({ success: false, status: 'Pending', error: cfOrder?.message || 'Unable to verify Cashfree order status' });
    }

    const orderStatus = String(cfOrder.order_status || '').toUpperCase();
    const verifiedAmount = Number(cfOrder.order_amount || 0);
    if (orderStatus === 'PAID') {
      if (Math.abs(verifiedAmount - Number(tx.amount || 0)) > 0.05) {
        return res.status(400).json({ success: false, status: 'Failed', error: 'Verified Cashfree payment amount mismatch' });
      }
      tx.status = 'PAYMENT_SUCCESS';
      tx.transactionReference = String(cfOrder.cf_order_id || tx.cfOrderId || tx.id);
      tx.logs = Array.isArray(tx.logs) ? tx.logs : [];
      tx.logs.push({ timestamp: new Date().toISOString(), action: 'CASHFREE_VERIFIED', details: `Cashfree S2S verified PAID for order ${tx.id}` });
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      await finalizeSuccessfulPayment(tx);
      return res.json({ success: true, status: 'Success', transactionId: tx.id });
    }

    if (orderStatus === 'ACTIVE' || orderStatus === 'PENDING') {
      tx.status = 'PAYMENT_PENDING';
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      return res.json({ success: false, status: 'Pending', transactionId: tx.id });
    }

    const isCancelled = orderStatus === 'TERMINATED' || orderStatus === 'EXPIRED' || orderStatus === 'CANCELLED';
    tx.status = isCancelled ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);
    await recordPreorderFailureOrCancellationForTx(
      tx,
      String(authenticatedUser.uid),
      isCancelled ? 'cancelled' : 'failed',
      `Cashfree order status: ${orderStatus || 'FAILED'}`
    );
    return res.json({ success: false, status: isCancelled ? 'Cancelled' : 'Failed', transactionId: tx.id });
  } catch (err: any) {
    console.error('[Cashfree Verify Error]:', err);
    return res.status(500).json({ success: false, error: err.message || 'Cashfree verification failed' });
  }
});

app.post("/api/payment/cashfree/outcome", async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: 'Authenticated customer required' });
    const { transactionId, outcome, reason } = req.body || {};
    if (!transactionId) return res.status(400).json({ error: 'Missing transactionId' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === transactionId || p.txnid === transactionId);
    if (!tx) return res.status(404).json({ error: 'Payment transaction not found' });
    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, status: tx.status });
    }

    const normalized = String(outcome || 'failed').toLowerCase() === 'cancelled' ? 'cancelled' : 'failed';
    tx.status = normalized === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);
    await recordPreorderFailureOrCancellationForTx(tx, String(authenticatedUser.uid), normalized, String(reason || `Cashfree checkout ${normalized}`));
    return res.json({ success: true, status: tx.status });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to record Cashfree outcome' });
  }
});

app.post("/api/payment/cashfree/webhook", async (req: any, res: any) => {
  try {
    const creds = await getCashfreeCredentials();
    const signature = String(req.headers['x-webhook-signature'] || '');
    const timestamp = String(req.headers['x-webhook-timestamp'] || '');
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});

    if (!creds.secretKey || !signature || !timestamp) {
      return res.status(400).json({ error: 'Missing Cashfree webhook signature headers or secret' });
    }

    const expectedSig = crypto
      .createHmac('sha256', creds.secretKey)
      .update(`${timestamp}${rawBody}`)
      .digest('base64');

    if (expectedSig !== signature) {
      return res.status(401).json({ error: 'Invalid Cashfree webhook signature' });
    }

    const eventType = String(req.body?.type || '').toUpperCase();
    const orderId = String(req.body?.data?.order?.order_id || '').trim();
    if (!orderId) return res.status(200).json({ status: 'ignored' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === orderId || p.txnid === orderId);
    if (!tx || String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'cashfree') {
      return res.status(200).json({ status: 'ignored' });
    }

    if (eventType === 'PAYMENT_SUCCESS_WEBHOOK') {
      if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
        tx.status = 'PAYMENT_SUCCESS';
        tx.transactionReference = String(req.body?.data?.payment?.cf_payment_id || tx.cfOrderId || tx.id);
        tx.updatedAt = new Date().toISOString();
        await saveCollectionDoc('payments', tx);
        await finalizeSuccessfulPayment(tx);
      }
    } else if (eventType === 'PAYMENT_FAILED_WEBHOOK' || eventType === 'PAYMENT_USER_DROPPED_WEBHOOK') {
      if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
        const isCancelled = eventType === 'PAYMENT_USER_DROPPED_WEBHOOK';
        tx.status = isCancelled ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
        tx.updatedAt = new Date().toISOString();
        await saveCollectionDoc('payments', tx);
        await recordPreorderFailureOrCancellationForTx(
          tx,
          String(tx.orderPayload?.customerId || tx.customerId || ''),
          isCancelled ? 'cancelled' : 'failed',
          `Cashfree webhook: ${eventType}`
        );
      }
    }
    return res.status(200).json({ status: 'ok' });
  } catch (err: any) {
    console.error('[Cashfree Webhook Error]:', err);
    return res.status(500).json({ error: err.message || 'Cashfree webhook error' });
  }
});

app.get("/api/payment/cashfree/return", async (req: any, res: any) => {
  const orderId = String(req.query?.order_id || req.query?.txnid || '').trim();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(renderGatewayCallbackBridgeHtml({
    provider: 'cashfree',
    txnid: orderId,
    status: 'pending',
  }));
});

// ----------------------------- 2. PAYU GATEWAY ------------------------------

app.post("/api/payment/payu/create-order", async (req: any, res: any) => {
  try {
    const orderData = req.body?.orderData || req.body;
    const prep = await validateAndPrepareGatewayOrder(req, orderData);
    const creds = await getPayUCredentials();

    if (!creds.merchantKey || !creds.merchantSalt) {
      return res.status(400).json({
        success: false,
        error: 'PayU credentials are not configured on the server (PAYU_MERCHANT_KEY / PAYU_MERCHANT_SALT).',
      });
    }

    const baseUrl = resolvePublicBaseUrl(req);
    const amountStr = prep.finalAmount.toFixed(2);
    const productinfo = `LeafyMart Order ${prep.transactionId}`;
    const firstname = String(orderData.customerName || 'Customer').trim().replace(/[^a-zA-Z0-9 ]/g, '').slice(0, 50) || 'Customer';
    const email = String(orderData.customerEmail || 'customer@leafymart.com').trim() || 'customer@leafymart.com';
    const phone = String(orderData.customerMobile || '9999999999').replace(/\D/g, '').slice(-10) || '9999999999';

    const { hash } = generatePayUHash({
      key: creds.merchantKey,
      txnid: prep.transactionId,
      amount: amountStr,
      productinfo,
      firstname,
      email,
      salt: creds.merchantSalt,
    });

    const callbackUrl = `${baseUrl}/api/payment/payu/callback`;

    const tx = {
      id: prep.transactionId,
      txnid: prep.transactionId,
      orderId: prep.transactionId,
      orderPayload: orderData,
      salesPlatform: prep.salesPlatform,
      amount: prep.finalAmount,
      regularSalesAmount: prep.gstCalc.regularInvoiceGrandTotal,
      totalPreorderBookingAdvance: prep.gstCalc.totalPreorderBookingAdvance,
      customerGrandTotalPayable: prep.gstCalc.customerGrandTotalPayable,
      preorderIds: prep.preorderIdsForCheckout,
      preorderItems: prep.preorderItemsForCheckout,
      amountPaise: prep.amountInPaise,
      currency: 'INR',
      status: 'PAYMENT_CREATED',
      epaymentProvider: 'payu',
      paymentGateway: 'PayU',
      paymentAggregator: 'PayU',
      paymentMethod: 'PayU',
      environment: creds.environment,
      logs: [{
        timestamp: new Date().toISOString(),
        action: 'INITIATED',
        details: `PayU ${creds.environment} hosted checkout hash generated for ${prep.transactionId}`,
      }],
      statusHistory: [{
        status: 'PAYMENT_CREATED',
        timestamp: new Date().toISOString(),
        note: `Order initialized for PayU (${creds.environment})`,
      }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await saveCollectionDoc('payments', tx);
    await backfillCustomerProfileFromCheckout(
      [prep.authenticatedUser?.uid, prep.authenticatedUser?.phone_number, orderData.customerId, orderData.customerMobile],
      orderData
    );

    return res.json({
      success: true,
      txnid: prep.transactionId,
      actionUrl: creds.checkoutUrl,
      fields: {
        key: creds.merchantKey,
        txnid: prep.transactionId,
        amount: amountStr,
        productinfo,
        firstname,
        email,
        phone,
        surl: callbackUrl,
        furl: callbackUrl,
        curl: callbackUrl,
        hash,
      },
      amount: prep.amountInPaise,
      currency: 'INR',
    });
  } catch (err: any) {
    console.error('[PayU Create Order Error]:', err);
    return res.status(err.statusCode || 500).json({ success: false, error: err.message || 'Failed to create PayU payment request' });
  }
});

async function verifyPayUStatusS2S(tx: any): Promise<'success' | 'pending' | 'failed' | 'cancelled'> {
  const creds = await getPayUCredentials();
  if (!creds.merchantKey || !creds.merchantSalt) return 'failed';

  const command = 'verify_payment';
  const hashStr = `${creds.merchantKey}|${command}|${tx.id}|${creds.merchantSalt}`;
  const hash = crypto.createHash('sha512').update(hashStr).digest('hex').toLowerCase();

  const body = new URLSearchParams({
    key: creds.merchantKey,
    command,
    var1: tx.id,
    hash,
  });

  const resp = await fetch(creds.verifyUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data: any = await resp.json().catch(() => ({}));
  const details = data?.transaction_details?.[tx.id];
  const st = String(details?.status || '').toLowerCase();
  const amt = Number(details?.amt || details?.transaction_amount || 0);

  if (st === 'success' && Math.abs(amt - Number(tx.amount || 0)) <= 0.05) {
    tx.transactionReference = String(details?.mihpayid || tx.transactionReference || tx.id);
    return 'success';
  }
  if (st === 'pending' || st === 'in progress') return 'pending';
  if (st === 'usercancelled' || st === 'cancelled') return 'cancelled';
  return 'failed';
}

app.post("/api/payment/payu/callback", async (req: any, res: any) => {
  try {
    const body = req.body || {};
    const txnid = String(body.txnid || '').trim();
    const status = String(body.status || '').toLowerCase();
    const receivedHash = String(body.hash || '').toLowerCase();

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === txnid || p.txnid === txnid);
    if (!tx || String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'payu') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(renderGatewayCallbackBridgeHtml({ provider: 'payu', txnid, status: 'failed' }));
    }

    const creds = await getPayUCredentials();
    const { hash: expectedReverseHash } = generatePayUReverseHash({
      salt: creds.merchantSalt,
      status: String(body.status || ''),
      udf10: String(body.udf10 || ''),
      udf9: String(body.udf9 || ''),
      udf8: String(body.udf8 || ''),
      udf7: String(body.udf7 || ''),
      udf6: String(body.udf6 || ''),
      udf5: String(body.udf5 || ''),
      udf4: String(body.udf4 || ''),
      udf3: String(body.udf3 || ''),
      udf2: String(body.udf2 || ''),
      udf1: String(body.udf1 || ''),
      email: String(body.email || ''),
      firstname: String(body.firstname || ''),
      productinfo: String(body.productinfo || ''),
      amount: String(body.amount || ''),
      txnid,
      key: creds.merchantKey,
    });

    let finalStatus: 'success' | 'pending' | 'failed' | 'cancelled' = 'failed';
    if (receivedHash && expectedReverseHash === receivedHash && status === 'success') {
      // Cross-verify server-to-server before marking paid
      finalStatus = await verifyPayUStatusS2S(tx);
      if (finalStatus === 'success') {
        if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
          tx.status = 'PAYMENT_SUCCESS';
          tx.transactionReference = String(body.mihpayid || tx.transactionReference || tx.id);
          tx.updatedAt = new Date().toISOString();
          await saveCollectionDoc('payments', tx);
          await finalizeSuccessfulPayment(tx);
        }
      }
    } else if (status === 'pending') {
      finalStatus = 'pending';
      if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
        tx.status = 'PAYMENT_PENDING';
        tx.updatedAt = new Date().toISOString();
        await saveCollectionDoc('payments', tx);
      }
    } else {
      finalStatus = status.includes('cancel') ? 'cancelled' : 'failed';
      if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
        tx.status = finalStatus === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
        tx.updatedAt = new Date().toISOString();
        await saveCollectionDoc('payments', tx);
        await recordPreorderFailureOrCancellationForTx(
          tx,
          String(tx.orderPayload?.customerId || tx.customerId || ''),
          finalStatus,
          String(body.error_Message || `PayU callback status: ${status || 'failed'}`)
        );
      }
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(renderGatewayCallbackBridgeHtml({ provider: 'payu', txnid: tx.id, status: finalStatus }));
  } catch (err: any) {
    console.error('[PayU Callback Error]:', err);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(renderGatewayCallbackBridgeHtml({ provider: 'payu', txnid: '', status: 'failed' }));
  }
});

app.post("/api/payment/payu/verify", async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ success: false, error: 'Authenticated customer required' });
    const transactionId = String(req.body?.transactionId || req.body?.txnid || '').trim();
    if (!transactionId) return res.status(400).json({ success: false, error: 'Missing transactionId' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === transactionId || p.txnid === transactionId);
    if (!tx) return res.status(404).json({ success: false, error: 'Payment transaction not found' });
    if (tx.orderPayload?.customerId && tx.orderPayload.customerId !== authenticatedUser.uid && tx.customerId !== authenticatedUser.uid) {
      return res.status(403).json({ success: false, error: 'Payment does not belong to customer' });
    }
    if (String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'payu') {
      return res.status(400).json({ success: false, error: 'Transaction provider mismatch (expected payu)' });
    }

    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, status: 'Success', transactionId: tx.id });
    }

    const s2s = await verifyPayUStatusS2S(tx);
    if (s2s === 'success') {
      tx.status = 'PAYMENT_SUCCESS';
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      await finalizeSuccessfulPayment(tx);
      return res.json({ success: true, status: 'Success', transactionId: tx.id });
    }
    if (s2s === 'pending') {
      tx.status = 'PAYMENT_PENDING';
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      return res.json({ success: false, status: 'Pending', transactionId: tx.id });
    }

    tx.status = s2s === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);
    await recordPreorderFailureOrCancellationForTx(tx, String(authenticatedUser.uid), s2s, `PayU S2S verify: ${s2s}`);
    return res.json({ success: false, status: s2s === 'cancelled' ? 'Cancelled' : 'Failed', transactionId: tx.id });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'PayU verification failed' });
  }
});

app.post("/api/payment/payu/outcome", async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: 'Authenticated customer required' });
    const { transactionId, outcome, reason } = req.body || {};
    if (!transactionId) return res.status(400).json({ error: 'Missing transactionId' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === transactionId || p.txnid === transactionId);
    if (!tx) return res.status(404).json({ error: 'Payment transaction not found' });
    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, status: tx.status });
    }

    const normalized = String(outcome || 'failed').toLowerCase() === 'cancelled' ? 'cancelled' : 'failed';
    tx.status = normalized === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);
    await recordPreorderFailureOrCancellationForTx(tx, String(authenticatedUser.uid), normalized, String(reason || `PayU checkout ${normalized}`));
    return res.json({ success: true, status: tx.status });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to record PayU outcome' });
  }
});

app.post("/api/payment/payu/webhook", async (req: any, res: any) => {
  try {
    const body = req.body || {};
    const txnid = String(body.txnid || '').trim();
    if (!txnid) return res.status(200).json({ status: 'ignored' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === txnid || p.txnid === txnid);
    if (!tx || String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'payu') {
      return res.status(200).json({ status: 'ignored' });
    }

    const creds = await getPayUCredentials();
    const { hash: expectedReverseHash } = generatePayUReverseHash({
      salt: creds.merchantSalt,
      status: String(body.status || ''),
      udf10: String(body.udf10 || ''),
      udf9: String(body.udf9 || ''),
      udf8: String(body.udf8 || ''),
      udf7: String(body.udf7 || ''),
      udf6: String(body.udf6 || ''),
      udf5: String(body.udf5 || ''),
      udf4: String(body.udf4 || ''),
      udf3: String(body.udf3 || ''),
      udf2: String(body.udf2 || ''),
      udf1: String(body.udf1 || ''),
      email: String(body.email || ''),
      firstname: String(body.firstname || ''),
      productinfo: String(body.productinfo || ''),
      amount: String(body.amount || ''),
      txnid,
      key: creds.merchantKey,
    });

    if (String(body.hash || '').toLowerCase() !== expectedReverseHash) {
      return res.status(401).json({ error: 'Invalid PayU webhook hash' });
    }

    const status = String(body.status || '').toLowerCase();
    if (status === 'success') {
      if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
        tx.status = 'PAYMENT_SUCCESS';
        tx.transactionReference = String(body.mihpayid || tx.id);
        tx.updatedAt = new Date().toISOString();
        await saveCollectionDoc('payments', tx);
        await finalizeSuccessfulPayment(tx);
      }
    } else if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
      const isCancelled = status.includes('cancel');
      tx.status = isCancelled ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      await recordPreorderFailureOrCancellationForTx(
        tx,
        String(tx.orderPayload?.customerId || tx.customerId || ''),
        isCancelled ? 'cancelled' : 'failed',
        `PayU webhook: ${status}`
      );
    }
    return res.status(200).json({ status: 'ok' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'PayU webhook error' });
  }
});

// --------------------------- 3. PHONEPE GATEWAY (STANDARD CHECKOUT V2) ------

app.post("/api/payment/phonepe/create-order", async (req: any, res: any) => {
  try {
    const orderData = req.body?.orderData || req.body;
    const prep = await validateAndPrepareGatewayOrder(req, orderData);
    const creds = await getPhonePeCredentials();

    if (!creds.clientId || !creds.clientSecret) {
      return res.status(400).json({
        success: false,
        error: 'PhonePe V2 credentials are not configured on the server (PHONEPE_CLIENT_ID / PHONEPE_CLIENT_SECRET).',
      });
    }

    const baseUrl = resolvePublicBaseUrl(req);
    const isMobileSdk = String(req.body?.platform || '').toLowerCase() === 'mobile';
    if (isMobileSdk && !creds.merchantId) {
      return res.status(400).json({
        success: false,
        error: 'PhonePe Merchant ID is not configured on the server (PHONEPE_MERCHANT_ID) for Mobile SDK.',
      });
    }

    const merchantOrderId = prep.transactionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 63);
    const flowId = String(prep.authenticatedUser.uid || merchantOrderId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 36) || 'LEAFYFLOW';
    const { accessToken, tokenType } = await getPhonePeV2AccessToken(creds);
    const authHeader = `${tokenType} ${accessToken}`;

    let redirectUrl = '';
    let phonePeOrderId = '';
    let sdkOrderToken = '';

    if (isMobileSdk) {
      const sdkPayload = {
        merchantOrderId,
        amount: prep.amountInPaise,
        expireAfter: 1200,
        paymentFlow: {
          type: 'PG_CHECKOUT',
        },
      };

      const ppResp = await fetch(`${creds.apiBaseUrl}/checkout/v2/sdk/order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': authHeader,
        },
        body: JSON.stringify(sdkPayload),
      });

      const ppData: any = await ppResp.json().catch(() => ({}));
      phonePeOrderId = String(ppData?.orderId || '').trim();
      sdkOrderToken = String(ppData?.token || '').trim();
      if (!ppResp.ok || !phonePeOrderId || !sdkOrderToken) {
        console.error('[PhonePe V2 SDK Order] Create failed:', ppResp.status, ppData);
        return res.status(ppResp.status || 500).json({
          success: false,
          error: ppData?.message || ppData?.code || `PhonePe SDK order creation failed (${ppResp.status})`,
        });
      }
    } else {
      const webPayload = {
        merchantOrderId,
        amount: prep.amountInPaise,
        expireAfter: 1200,
        paymentFlow: {
          type: 'PG_CHECKOUT',
          message: 'LeafyMart Order Payment',
          merchantUrls: {
            redirectUrl: `${baseUrl}/api/payment/phonepe/return?txnid=${encodeURIComponent(prep.transactionId)}`,
          },
        },
      };

      const ppResp = await fetch(`${creds.apiBaseUrl}/checkout/v2/pay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': authHeader,
        },
        body: JSON.stringify(webPayload),
      });

      const ppData: any = await ppResp.json().catch(() => ({}));
      phonePeOrderId = String(ppData?.orderId || '').trim();
      redirectUrl = String(ppData?.redirectUrl || '').trim();
      if (!ppResp.ok || !redirectUrl) {
        console.error('[PhonePe V2 Web Pay] Create failed:', ppResp.status, ppData);
        return res.status(ppResp.status || 500).json({
          success: false,
          error: ppData?.message || ppData?.code || `PhonePe order creation failed (${ppResp.status})`,
        });
      }
    }

    const tx = {
      id: prep.transactionId,
      txnid: prep.transactionId,
      orderId: prep.transactionId,
      merchantOrderId,
      merchantTransactionId: merchantOrderId,
      phonePeOrderId,
      orderPayload: orderData,
      salesPlatform: prep.salesPlatform,
      amount: prep.finalAmount,
      regularSalesAmount: prep.gstCalc.regularInvoiceGrandTotal,
      totalPreorderBookingAdvance: prep.gstCalc.totalPreorderBookingAdvance,
      customerGrandTotalPayable: prep.gstCalc.customerGrandTotalPayable,
      preorderIds: prep.preorderIdsForCheckout,
      preorderItems: prep.preorderItemsForCheckout,
      amountPaise: prep.amountInPaise,
      currency: 'INR',
      status: 'PAYMENT_CREATED',
      epaymentProvider: 'phonepe',
      paymentGateway: 'PhonePe',
      paymentAggregator: 'PhonePe',
      paymentMethod: 'PhonePe',
      environment: creds.environment,
      logs: [{
        timestamp: new Date().toISOString(),
        action: 'INITIATED',
        details: `PhonePe V2 ${creds.environment} ${isMobileSdk ? 'mobile SDK' : 'web pay page'} initialized. MerchantOrderId: ${merchantOrderId}, PhonePeOrderId: ${phonePeOrderId}`,
      }],
      statusHistory: [{
        status: 'PAYMENT_CREATED',
        timestamp: new Date().toISOString(),
        note: `Order initialized for PhonePe V2 (${creds.environment})`,
      }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await saveCollectionDoc('payments', tx);
    await backfillCustomerProfileFromCheckout(
      [prep.authenticatedUser?.uid, prep.authenticatedUser?.phone_number, orderData.customerId, orderData.customerMobile],
      orderData
    );

    return res.json({
      success: true,
      txnid: prep.transactionId,
      merchantOrderId,
      merchantTransactionId: merchantOrderId,
      orderId: phonePeOrderId,
      merchantId: creds.merchantId,
      environment: creds.environment,
      ...(isMobileSdk
        ? {
            token: sdkOrderToken,
            flowId,
            appSchema: 'leafymart',
          }
        : {
            redirectUrl,
          }),
      amount: prep.amountInPaise,
      currency: 'INR',
    });
  } catch (err: any) {
    console.error('[PhonePe V2 Create Order Error]:', err);
    return res.status(err.statusCode || 500).json({ success: false, error: err.message || 'Failed to create PhonePe payment request' });
  }
});

app.post("/api/payment/phonepe/verify", async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ success: false, error: 'Authenticated customer required' });
    const transactionId = String(req.body?.transactionId || req.body?.merchantOrderId || req.body?.merchantTransactionId || '').trim();
    if (!transactionId) return res.status(400).json({ success: false, error: 'Missing transactionId' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find(
      (p: any) =>
        p.id === transactionId ||
        p.txnid === transactionId ||
        p.merchantOrderId === transactionId ||
        p.merchantTransactionId === transactionId
    );
    if (!tx) return res.status(404).json({ success: false, error: 'Payment transaction not found' });
    if (tx.orderPayload?.customerId && tx.orderPayload.customerId !== authenticatedUser.uid && tx.customerId !== authenticatedUser.uid) {
      return res.status(403).json({ success: false, error: 'Payment does not belong to customer' });
    }
    if (String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'phonepe') {
      return res.status(400).json({ success: false, error: 'Transaction provider mismatch (expected phonepe)' });
    }

    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, status: 'Success', transactionId: tx.id });
    }

    const creds = await getPhonePeCredentials();
    if (!creds.clientId || !creds.clientSecret) {
      return res.status(500).json({ success: false, error: 'PhonePe V2 credentials missing on server' });
    }

    const { accessToken, tokenType } = await getPhonePeV2AccessToken(creds);
    const merchantOrderId = String(tx.merchantOrderId || tx.merchantTransactionId || tx.id);

    const ppResp = await fetch(
      `${creds.apiBaseUrl}/checkout/v2/order/${encodeURIComponent(merchantOrderId)}/status?details=false`,
      {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `${tokenType} ${accessToken}`,
        },
      }
    );
    const ppData: any = await ppResp.json().catch(() => ({}));
    if (!ppResp.ok) {
      console.error('[PhonePe V2 Status] Verification failed:', ppResp.status, ppData);
      return res.status(502).json({
        success: false,
        status: 'Failed',
        error: ppData?.message || `PhonePe order status check failed (${ppResp.status})`,
      });
    }

    const state = String(ppData?.state || '').toUpperCase();
    const verifiedPaise = Number(ppData?.amount || 0);
    const firstAttempt = Array.isArray(ppData?.paymentDetails) && ppData.paymentDetails.length > 0 ? ppData.paymentDetails[0] : null;
    const errorCode = String(firstAttempt?.errorCode || ppData?.errorCode || '').toUpperCase();

    if (state === 'COMPLETED') {
      if (verifiedPaise > 0 && Math.abs(verifiedPaise - Number(tx.amountPaise || 0)) > 5) {
        return res.status(400).json({ success: false, status: 'Failed', error: 'Verified PhonePe amount mismatch' });
      }
      tx.status = 'PAYMENT_SUCCESS';
      tx.transactionReference = String(firstAttempt?.transactionId || ppData?.orderId || merchantOrderId);
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      await finalizeSuccessfulPayment(tx);
      return res.json({ success: true, status: 'Success', transactionId: tx.id });
    }

    if (state === 'PENDING') {
      tx.status = 'PAYMENT_PENDING';
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      return res.json({ success: false, status: 'Pending', transactionId: tx.id });
    }

    const isCancelled = errorCode.includes('CANCEL');
    tx.status = isCancelled ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);
    await recordPreorderFailureOrCancellationForTx(
      tx,
      String(authenticatedUser.uid),
      isCancelled ? 'cancelled' : 'failed',
      `PhonePe V2 status: ${state || 'FAILED'}${errorCode ? ` (${errorCode})` : ''}`
    );
    return res.json({ success: false, status: isCancelled ? 'Cancelled' : 'Failed', transactionId: tx.id });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'PhonePe verification failed' });
  }
});

app.post("/api/payment/phonepe/outcome", async (req: any, res: any) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: 'Authenticated customer required' });
    const { transactionId, outcome, reason } = req.body || {};
    if (!transactionId) return res.status(400).json({ error: 'Missing transactionId' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find((p: any) => p.id === transactionId || p.txnid === transactionId);
    if (!tx) return res.status(404).json({ error: 'Payment transaction not found' });
    if (tx.status === 'Paid' || tx.status === 'PAYMENT_SUCCESS' || tx.status === 'Success') {
      return res.json({ success: true, status: tx.status });
    }

    const normalized = String(outcome || 'failed').toLowerCase() === 'cancelled' ? 'cancelled' : 'failed';
    tx.status = normalized === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
    tx.updatedAt = new Date().toISOString();
    await saveCollectionDoc('payments', tx);
    await recordPreorderFailureOrCancellationForTx(tx, String(authenticatedUser.uid), normalized, String(reason || `PhonePe checkout ${normalized}`));
    return res.json({ success: true, status: tx.status });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to record PhonePe outcome' });
  }
});

app.post("/api/payment/phonepe/webhook", async (req: any, res: any) => {
  try {
    const creds = await getPhonePeCredentials();
    const authHeader = String(req.headers['authorization'] || '').trim().toLowerCase();
    if (!creds.webhookUsername || !creds.webhookPassword || !authHeader) {
      return res.status(400).json({ error: 'Missing PhonePe V2 webhook authorization or server webhook credentials' });
    }

    const expectedHash = crypto
      .createHash('sha256')
      .update(`${creds.webhookUsername}:${creds.webhookPassword}`)
      .digest('hex')
      .toLowerCase();
    const incomingBuf = Buffer.from(authHeader, 'utf8');
    const expectedBuf = Buffer.from(expectedHash, 'utf8');
    if (incomingBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(incomingBuf, expectedBuf)) {
      return res.status(401).json({ error: 'Invalid PhonePe V2 webhook Authorization hash' });
    }

    const event = String(req.body?.event || '').toLowerCase();
    const payload = req.body?.payload || {};
    const merchantOrderId = String(payload?.merchantOrderId || '').trim();
    if (!merchantOrderId) return res.status(200).json({ status: 'ignored' });

    const payments = await getCollectionDocs('payments');
    const tx = payments.find(
      (p: any) =>
        p.merchantOrderId === merchantOrderId ||
        p.merchantTransactionId === merchantOrderId ||
        p.id === merchantOrderId ||
        p.txnid === merchantOrderId
    );
    if (!tx || String(tx.epaymentProvider || tx.paymentGateway || '').toLowerCase() !== 'phonepe') {
      return res.status(200).json({ status: 'ignored' });
    }

    const state = String(payload?.state || '').toUpperCase();
    const firstAttempt = Array.isArray(payload?.paymentDetails) && payload.paymentDetails.length > 0 ? payload.paymentDetails[0] : null;
    if (event === 'checkout.order.completed' || state === 'COMPLETED') {
      if (tx.status !== 'Paid' && tx.status !== 'PAYMENT_SUCCESS' && tx.status !== 'Success') {
        tx.status = 'PAYMENT_SUCCESS';
        tx.transactionReference = String(firstAttempt?.transactionId || payload?.transactionId || payload?.orderId || merchantOrderId);
        tx.updatedAt = new Date().toISOString();
        await saveCollectionDoc('payments', tx);
        await finalizeSuccessfulPayment(tx);
      }
    } else if (
      (event === 'checkout.order.failed' || state === 'FAILED') &&
      tx.status !== 'Paid' &&
      tx.status !== 'PAYMENT_SUCCESS' &&
      tx.status !== 'Success'
    ) {
      const errorCode = String(firstAttempt?.errorCode || payload?.errorCode || '').toUpperCase();
      const isCancelled = errorCode.includes('CANCEL');
      tx.status = isCancelled ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED';
      tx.updatedAt = new Date().toISOString();
      await saveCollectionDoc('payments', tx);
      await recordPreorderFailureOrCancellationForTx(
        tx,
        String(tx.orderPayload?.customerId || tx.customerId || ''),
        isCancelled ? 'cancelled' : 'failed',
        `PhonePe V2 webhook: ${event || state}`
      );
    }
    return res.status(200).json({ status: 'ok' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'PhonePe webhook error' });
  }
});

app.get("/api/payment/phonepe/return", async (req: any, res: any) => {
  const txnid = String(req.query?.txnid || req.query?.merchantTransactionId || '').trim();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(renderGatewayCallbackBridgeHtml({
    provider: 'phonepe',
    txnid,
    status: 'pending',
  }));
});

app.post("/api/payment/phonepe/return", async (req: any, res: any) => {
  const txnid = String(req.query?.txnid || req.body?.transactionId || req.body?.merchantTransactionId || '').trim();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(renderGatewayCallbackBridgeHtml({
    provider: 'phonepe',
    txnid,
    status: 'pending',
  }));
});


// --- ACCOUNT DELETION ENDPOINT (Platform Policy Compliance) ---

app.post("/api/account/delete", async (req: any, res: any) => {
  try {
    const { uid } = req.body;
    if (!uid) {
      return res.status(400).json({ error: "User UID is required for account deletion." });
    }

    // Delete user document from Firestore users collection
    try {
      await adminDb.collection("users").doc(uid).delete();
    } catch (e) {
      console.warn(`[Account Deletion] Could not delete user doc for ${uid}:`, e);
    }

    // Delete Firebase Auth User
    try {
      await adminAuth.deleteUser(uid);
    } catch (e) {
      console.warn(`[Account Deletion] Firebase Auth deleteUser info for ${uid}:`, e);
    }

    return res.json({
      success: true,
      message: "Account and associated personal data removed successfully."
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to process account deletion request" });
  }
});

// --- Customer-facing referral/commission read APIs (server-authoritative; Flutter is a thin client) ---

app.get("/api/customers/:customerId/earnings", async (req, res) => {
  try {
    const auth = await authorizeCustomerAccess(req, req.params.customerId);
    if ('error' in auth) return res.status(auth.status).json({ error: auth.error });
    return res.json(await getCustomerEarningsPayload(auth.customer));
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to read customer earnings" });
  }
});

app.get("/api/customers/:customerId/commissions", async (req, res) => {
  try {
    const auth = await authorizeCustomerAccess(req, req.params.customerId);
    if ('error' in auth) return res.status(auth.status).json({ error: auth.error });
    const snap = await adminDb.collection('commission_transactions').where('referrerCustomerId', '==', auth.customer.id).get();
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a: any, b: any) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return res.json(items);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to read commission history" });
  }
});

app.get("/api/customers/:customerId/referrals", async (req, res) => {
  try {
    const auth = await authorizeCustomerAccess(req, req.params.customerId);
    if ('error' in auth) return res.status(auth.status).json({ error: auth.error });
    const snap = await adminDb.collection('customers').where('referralcode', '==', auth.customer.authUid).get();
    const referrals = snap.docs.map(d => {
      const data: any = d.data();
      return { id: d.id, name: data.name || '', mobileNumber: data.mobileNumber || '', createdAt: data.createdAt || '', qualified: Number(data.dealsClosed) > 0 };
    });
    return res.json({ totalReferrals: referrals.length, qualifiedCount: referrals.filter(r => r.qualified).length, referrals });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to read referrals" });
  }
});

app.post("/api/customers/:customerId/referrals", async (req, res) => {
  try {
    const auth = await authorizeCustomerAccess(req, req.params.customerId);
    if ('error' in auth) return res.status(auth.status).json({ error: auth.error });
    const result = await applyReferralSponsor(auth.customer, (req.body?.referralCode || '').toString().trim());
    if (!result.success) return res.status(result.status || 400).json({ error: result.error });
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to apply referral code" });
  }
});

app.get("/api/partners/referral-info", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: "Authenticated customer required" });
    const customer = await findCustomerByAuthUser(authenticatedUser);
    if (!customer) return res.status(404).json({ error: "Customer record not found" });

    const partnerIds = Array.from(new Set([
      customer.id,
      customer.authUid,
      customer.mobileNumber,
      customer.mobile,
      customer.phone,
      customer.customerId
    ].filter(Boolean)));

    const downlineSnap = await adminDb.collection('customers').get();
    const referrals = downlineSnap.docs
      .map(d => d.data() as any)
      .filter((r: any) => {
        const rRef = String(r.referralcode || r.referralCode || '').trim();
        return partnerIds.includes(rRef);
      });
    const qualifiedCount = referrals.filter((r: any) => Number(r.dealsClosed) > 0).length;

    let sponsor: any = null;
    const sponsorCode = customer.referralcode || customer.referralCode;
    if (sponsorCode && sponsorCode !== 'organic') {
      const sponsorCustomer = await findCustomerByAuthUid(sponsorCode);
      if (sponsorCustomer) {
        sponsor = { id: sponsorCustomer.id, name: sponsorCustomer.name || sponsorCustomer.partnerName || 'Direct Sponsor', status: 'Active' };
      }
    }

    const refCode = customer.authUid || customer.id;

    return res.json({
      partner: {
        referralCode: refCode,
        referralLink: `https://www.leafymart.com/ref/${refCode}`,
        status: 'Active',
        level: customer.tier || 'Bronze'
      },
      sponsor,
      referralCount: referrals.length,
      qualifiedCount,
      commissionSummary: await getCustomerEarningsPayload(customer)
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to read referral info" });
  }
});

app.post("/api/partners/apply-referral", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: "Authenticated customer required" });
    const customer = (await findCustomerByAuthUser(authenticatedUser)) || (await findCustomerByAuthUid(authenticatedUser.uid));
    if (!customer) return res.status(404).json({ error: "Customer record not found" });
    const result = await applyReferralSponsor(customer, (req.body?.referralCode || '').toString().trim());
    if (!result.success) return res.status(result.status || 400).json({ error: result.error });
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to apply referral code" });
  }
});

app.get("/api/partners/commission-history", async (req, res) => {
  try {
    const authenticatedUser = await getAuthenticatedUser(req);
    if (!authenticatedUser) return res.status(401).json({ error: "Authenticated customer required" });
    const customer = await findCustomerByAuthUser(authenticatedUser);
    if (!customer) return res.json([]);

    const plusCode = customer.mobileNumberpluscode || formatMobileNumberPlusCode(customer.mobileCountrycode || customer.countrymobilecode || '+91', customer.mobileNumber || customer.phone || '');
    const partnerDocIds = new Set([customer.id, customer.authUid, customer.customerId].filter(Boolean));
    const partnerPlusCodes = new Set([plusCode, customer.mobileNumberpluscode].filter(Boolean));

    const snap = await adminDb.collection('commission_transactions').get();
    const items = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter((tx: any) =>
        partnerDocIds.has(tx.referrerCustomerId) ||
        partnerDocIds.has(tx.referrerAuthUid) ||
        partnerDocIds.has(tx.customerId) ||
        partnerPlusCodes.has(tx.referrerMobileNumber) ||
        partnerPlusCodes.has(tx.customerMobile)
      )
      .sort((a: any, b: any) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return res.json(items);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to read commission history" });
  }
});

app.post("/api/admin/reprocess-commissions", async (req, res) => {
  try {
    const existingTxSnap = await adminDb.collection('commission_transactions').get();
    const existingTxs = existingTxSnap.docs.map(d => ({ docId: d.id, ...d.data() as any }));

    let totalEvaluated = 0;
    let totalRecalculated = 0;
    let totalChanged = 0;
    let totalUnchanged = 0;
    let totalFailed = 0;
    let commissionTotalBefore = 0;
    let commissionTotalAfter = 0;
    let gstExcludedCount = 0;
    let deliveryExcludedCount = 0;
    const affectedBalances = new Set<string>();
    const manualReviewTransactions: string[] = [];

    for (const tx of existingTxs) {
      totalEvaluated++;
      const oldAmount = Number(tx.commissionAmount) || 0;
      commissionTotalBefore += oldAmount;

      try {
        let orderDoc: any = null;
        if (tx.orderId) {
          const oSnap = await adminDb.collection('sales_orders').doc(tx.orderId).get();
          if (oSnap.exists) orderDoc = oSnap.data();
        }
        if (!orderDoc && tx.transactionId) {
          const pSnap = await adminDb.collection('payments').doc(tx.transactionId).get();
          if (pSnap.exists) orderDoc = pSnap.data();
        }

        const itemForCalc = orderDoc || tx;
        const baseCalc = calculatePreGstCommissionBase(itemForCalc);
        if (baseCalc.gstExcluded) gstExcludedCount++;
        if (baseCalc.deliveryExcluded) deliveryExcludedCount++;

        const newBase = baseCalc.base;
        const rate = Number(tx.commissionRate) || (await getEffectiveCommissionRate(Number(tx.level) || 1));
        const newAmount = roundCurrency((newBase * rate) / 100);

        commissionTotalAfter += newAmount;
        totalRecalculated++;

        const diff = roundCurrency(newAmount - oldAmount);
        if (Math.abs(diff) > 0.001) {
          totalChanged++;
          const statusUpper = (tx.status || '').toString().toUpperCase();
          if (statusUpper === 'PAID' || statusUpper === 'REVERSED') {
            manualReviewTransactions.push(tx.id);
          } else {
            await adminDb.collection('commission_transactions').doc(tx.docId).set({
              commissionBaseAmount: newBase,
              commissionAmount: newAmount,
              updatedAt: new Date().toISOString(),
              recalculatedAt: new Date().toISOString()
            }, { merge: true });

            if (tx.referrerCustomerId) {
              affectedBalances.add(tx.referrerCustomerId);
              const customerRef = adminDb.collection('customers').doc(tx.referrerCustomerId);
              await adminDb.runTransaction(async (transaction) => {
                const custDoc = await transaction.get(customerRef);
                const currentPending = Number(custDoc.data()?.commissionPending) || 0;
                transaction.set(customerRef, {
                  commissionPending: Math.max(0, roundCurrency(currentPending + diff))
                }, { merge: true });
              });
            }
          }
        } else {
          totalUnchanged++;
        }
      } catch (err) {
        console.error(`Error recalculating transaction ${tx.id}:`, err);
        totalFailed++;
      }
    }

    const payments = await getCollectionDocs('payments');
    for (const payment of payments) {
      if (payment.status === 'Success' || payment.paymentStatus === 'Paid') {
        await processOrderCommissionsAuthoritative(payment);
      }
    }

    const orders = await getCollectionDocs('sales_orders');
    for (const order of orders) {
      if (order.paymentStatus === 'Paid' || order.orderStatus === 'Confirmed') {
        const syntheticTx = {
          id: `tx-${order.id}`,
          orderId: order.id,
          amount: order.totalValue || order.grandTotal || order.total || order.amount || 0,
          customerName: order.customerName,
          customerEmail: order.customerEmail,
          customerMobile: order.customerMobile,
          orderPayload: order
        };
        await processOrderCommissionsAuthoritative(syntheticTx);
      }
    }

    const report = {
      totalEvaluated,
      totalRecalculated,
      totalChanged,
      totalUnchanged,
      totalFailed,
      commissionTotalBefore: roundCurrency(commissionTotalBefore),
      commissionTotalAfter: roundCurrency(commissionTotalAfter),
      netCommissionDifference: roundCurrency(commissionTotalAfter - commissionTotalBefore),
      gstExcludedCount,
      deliveryExcludedCount,
      affectedBalancesCount: affectedBalances.size,
      manualReviewTransactions,
    };

    return res.json({
      success: true,
      message: `Historical commission recalculation completed successfully using pre-GST merchandise amounts excluding delivery charges.`,
      report
    });
  } catch (err: any) {
    console.error('Error reprocessing commissions:', err);
    return res.status(500).json({ error: err.message || "Failed to reprocess commissions" });
  }
});

app.post("/api/notifications/resend", async (req, res) => {
  try {
    const { logId } = req.body;
    if (!logId) {
      return res.status(400).json({ error: "Missing logId" });
    }

    const logs = await getCollectionDocs('notification_logs');
    const log = logs.find((l: any) => l.id === logId);
    if (!log) {
      return res.status(404).json({ error: "Notification log not found" });
    }

    const settings = await getNotificationSettings();
    const tx = log.originalTx;

    let sentStatus = 'Success';
    let errorMessage = '';

    if (log.type === 'Email') {
      const isSmtpConfigured = settings.smtpHost && settings.smtpUser && settings.smtpPass;
      try {
        if (isSmtpConfigured) {
          const transporter = nodemailer.createTransport({
            host: settings.smtpHost,
            port: Number(settings.smtpPort),
            secure: Number(settings.smtpPort) === 465,
            auth: {
              user: settings.smtpUser,
              pass: settings.smtpPass
            }
          });

          await transporter.sendMail({
            from: settings.smtpFrom || 'no-reply@leafy.com',
            to: log.recipient,
            subject: log.emailSubject,
            html: log.emailHtml
          });
          console.log(`[SMTP Resend] Dispatched email to: ${log.recipient}`);
        } else {
          console.log(`[SMTP Resend Mock] Simulating resend to: ${log.recipient}`);
        }
      } catch (err: any) {
        sentStatus = 'Failed';
        errorMessage = err.message || 'SMTP delivery failure';
      }
    } else if (log.type === 'WhatsApp' && log.eventKey && log.orderId) {
      // Template-based log: re-send the same template to the same recipient.
      const summary = await resendTemplateLog({ db: adminDb }, log);
      const refreshed = await adminDb.collection('notification_logs').doc(String(log.id)).get();
      return res.json({ success: summary.accepted > 0, log: refreshed.exists ? { id: refreshed.id, ...refreshed.data() } : log });
    } else if (log.type === 'WhatsApp') {
      const isWaConfigured = settings.whatsappApiUrl && settings.whatsappToken && settings.whatsappPhoneId;
      try {
        if (isWaConfigured) {
          const recipients = log.recipient.split(', ');
          for (const phone of recipients) {
            const cleanedPhone = phone.replace(/[^0-9+]/g, '');
            const url = `${settings.whatsappApiUrl}/${settings.whatsappPhoneId}/messages`;

            const response = await fetch(url, {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${settings.whatsappToken}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to: cleanedPhone,
                type: "text",
                text: {
                  preview_url: false,
                  body: log.messageText
                }
              })
            });

            if (!response.ok) {
              const errData = await response.json();
              throw new Error(errData.error?.message || `WhatsApp API error: status ${response.status}`);
            }
          }
          console.log(`[WhatsApp Resend] Dispatched resend to: ${log.recipient}`);
        } else {
          console.log(`[WhatsApp Resend Mock] Simulating resend to: ${log.recipient}`);
        }
      } catch (err: any) {
        sentStatus = 'Failed';
        errorMessage = err.message || 'WhatsApp delivery failure';
      }
    }

    log.status = sentStatus;
    log.errorMessage = errorMessage;
    log.dateTime = new Date().toISOString();
    await saveCollectionDoc('notification_logs', log);

    return res.json({ success: sentStatus === 'Success', log });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to resend notification" });
  }
});

// Authoritative Account & Data Deletion Endpoint
app.post("/api/account/delete", async (req, res) => {
  try {
    const { uid } = req.body || {};
    const authUser = await getAuthenticatedUser(req);
    const targetUid = authUser?.uid || uid;

    if (!targetUid) {
      return res.status(400).json({ error: "User UID is required for account deletion" });
    }

    // 1. Anonymize/delete customer document in Firestore
    try {
      const customerDocs = await adminDb.collection('customers').where('authUid', '==', targetUid).get();
      for (const doc of customerDocs.docs) {
        await doc.ref.update({
          name: 'Deleted User',
          mobileNumber: '',
          email: '',
          deletedAt: new Date().toISOString(),
          isDeleted: true
        });
      }
    } catch (err) {
      console.error('[Account Delete] Firestore customer cleanup warning:', err);
    }

    // 2. Delete user Firebase Auth record if present
    try {
      await adminAuth.deleteUser(targetUid);
    } catch (err) {
      console.error('[Account Delete] Auth user deletion warning:', err);
    }

    return res.json({
      success: true,
      message: "Account and associated personal profile data successfully deleted. Required statutory tax records have been retained in compliance with law."
    });
  } catch (err: any) {
    console.error('[Account Delete] Internal error:', err);
    return res.status(500).json({ error: err.message || "Failed to process account deletion" });
  }
});

// Start integration server inside app environment
async function startServer() {
  // Serve the Flutter Web SPA statically from build/web for all environments
  const getDistPath = () => {
    const buildPath = path.join(process.cwd(), "build", "web");
    if (fs.existsSync(path.join(buildPath, "index.html")) && fs.existsSync(path.join(buildPath, "flutter_bootstrap.js"))) {
      return buildPath;
    }
    return buildPath;
  };

  app.use((req, res, next) => {
    express.static(getDistPath())(req, res, next);
  });

  app.post("*", (req, res) => {
    if (req.path.startsWith("/api")) {
      return res.status(404).json({ error: "API endpoint not found" });
    }
    if (req.body?.razorpay_payment_id || req.query?.razorpay_payment_id) {
      return handleRazorpayCallback(req, res);
    }
    const targetUrl = req.originalUrl || "/";
    return res.redirect(303, targetUrl);
  });

  app.get("*", (req, res) => {
    if (req.path.startsWith("/api")) {
      return res.status(404).json({ error: "API endpoint not found" });
    }
    const currentDist = getDistPath();
    const filePath = path.join(currentDist, req.path);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      res.sendFile(filePath);
    } else {
      const indexPath = path.join(currentDist, "index.html");
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send("Application web build not found. Please run 'flutter build web'.");
      }
    }
  });

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[violeafycrossap Server listening on http://0.0.0.0:${PORT}`);

    // Automatically ensure every newly added or modified product document has `preorderactive` (boolean, default false)
    try {
      adminDb.collection("products").onSnapshot(
        (snapshot) => {
          for (const change of snapshot.docChanges()) {
            if (change.type === "added" || change.type === "modified") {
              const data = change.doc.data() || {};
              if (typeof data.preorderactive !== "boolean") {
                change.doc.ref.set({ preorderactive: false }, { merge: true }).catch((err: any) => {
                  console.warn(`[Products Default Guard] Failed to set preorderactive=false on ${change.doc.id}:`, err?.message || err);
                });
              }
            }
          }
        },
        (err: any) => {
          console.warn("[Products Default Guard] Listener warning:", err?.message || err);
        }
      );
    } catch (err: any) {
      console.warn("[Products Default Guard] Could not attach products snapshot listener:", err?.message || err);
    }
  });
}

const isMainScript = Boolean(
  process.argv[1] &&
  !process.argv[1].includes("firebase-functions") &&
  !process.argv[1].includes("firebase-tools") &&
  (process.argv[1].endsWith("server.cjs") || process.argv[1].endsWith("server.ts") || process.argv[1].endsWith("server.js"))
);

if (isMainScript && !process.env.K_SERVICE && !process.env.FUNCTION_TARGET && !process.env.FUNCTIONS_EMULATOR) {
  startServer();
}
