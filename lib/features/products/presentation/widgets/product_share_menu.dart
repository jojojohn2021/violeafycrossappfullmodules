import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/config/compliance_config.dart';
import '../../../../core/theme/app_colors.dart';

/// Builds the canonical public LeafyMart URL for a product without session tokens or private data.
String buildCanonicalProductShareUrl(String productId) {
  final base = ComplianceConfig.websiteUrl.endsWith('/')
      ? ComplianceConfig.websiteUrl.substring(0, ComplianceConfig.websiteUrl.length - 1)
      : ComplianceConfig.websiteUrl;
  return '$base/product-detail/${Uri.encodeComponent(productId.trim())}';
}

/// Builds a mailto URI with the product name and canonical LeafyMart product URL.
Uri buildEmailShareUri({
  required String productName,
  required String productUrl,
}) {
  final subject = productName.trim().isNotEmpty ? productName.trim() : 'LeafyMart Product';
  final body = productName.trim().isNotEmpty
      ? 'Check out ${productName.trim()} on LeafyMart:\n$productUrl'
      : 'Check out this product on LeafyMart:\n$productUrl';
  final encodedSubject = Uri.encodeComponent(subject);
  final encodedBody = Uri.encodeComponent(body);
  return Uri.parse('mailto:?subject=$encodedSubject&body=$encodedBody');
}

/// Builds a Pinterest pin-create URL with product URL, description, and optional public image URL.
Uri buildPinterestShareUri({
  required String productName,
  required String productUrl,
  String? imageUrl,
}) {
  final params = <String, String>{
    'url': productUrl,
    if (imageUrl != null &&
        imageUrl.trim().isNotEmpty &&
        (imageUrl.trim().startsWith('https://') || imageUrl.trim().startsWith('http://')))
      'media': imageUrl.trim(),
    if (productName.trim().isNotEmpty) 'description': productName.trim(),
  };
  return Uri.https('www.pinterest.com', '/pin/create/button/', params);
}

/// Builds a Facebook sharer URL for the canonical product URL.
Uri buildFacebookShareUri({required String productUrl}) {
  return Uri.https('www.facebook.com', '/sharer/sharer.php', {'u': productUrl});
}

/// Builds an X (Twitter) intent URL with the product name and canonical product URL.
Uri buildXShareUri({
  required String productName,
  required String productUrl,
}) {
  final params = <String, String>{
    if (productName.trim().isNotEmpty) 'text': productName.trim(),
    'url': productUrl,
  };
  return Uri.https('x.com', '/intent/tweet', params);
}

/// Circular share trigger button placed in the product photo gallery.
/// Opens an anchored Amazon-style sharing popover with Email, Pinterest, Facebook, X, and Copy Link.
class ProductShareButton extends StatefulWidget {
  final String productId;
  final String productName;
  final String? productImageUrl;

  /// Optional override for launching external share URIs (used in widget tests).
  final Future<bool> Function(Uri uri)? onLaunchUri;

  const ProductShareButton({
    super.key,
    required this.productId,
    required this.productName,
    this.productImageUrl,
    this.onLaunchUri,
  });

  @override
  State<ProductShareButton> createState() => _ProductShareButtonState();
}

class _ProductShareButtonState extends State<ProductShareButton> {
  final GlobalKey _anchorKey = GlobalKey();
  bool _isMenuOpen = false;

  Future<void> _launchDestination(Uri uri, String label) async {
    try {
      bool launched;
      if (widget.onLaunchUri != null) {
        launched = await widget.onLaunchUri!(uri);
      } else {
        launched = await launchUrl(uri, mode: LaunchMode.externalApplication);
        if (!launched) {
          launched = await launchUrl(uri, mode: LaunchMode.platformDefault);
        }
      }
      if (!launched && mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(
            SnackBar(
              content: Text('Unable to open $label right now.'),
              behavior: SnackBarBehavior.floating,
              duration: const Duration(seconds: 2),
            ),
          );
      }
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text('Unable to open $label right now.'),
            behavior: SnackBarBehavior.floating,
            duration: const Duration(seconds: 2),
          ),
        );
    }
  }

  Future<void> _copyLink(String productUrl) async {
    await Clipboard.setData(ClipboardData(text: productUrl));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        const SnackBar(
          content: Text('Product link copied to clipboard'),
          behavior: SnackBarBehavior.floating,
          duration: Duration(seconds: 2),
        ),
      );
  }

  Future<void> _openShareMenu() async {
    if (_isMenuOpen) return;
    final renderBox = _anchorKey.currentContext?.findRenderObject() as RenderBox?;
    if (renderBox == null || !renderBox.hasSize) return;

    final anchorOrigin = renderBox.localToGlobal(Offset.zero);
    final anchorRect = anchorOrigin & renderBox.size;
    final productUrl = buildCanonicalProductShareUrl(widget.productId);

    setState(() => _isMenuOpen = true);
    try {
      await showGeneralDialog<void>(
        context: context,
        barrierDismissible: true,
        barrierLabel: 'Dismiss share menu',
        barrierColor: Colors.transparent,
        transitionDuration: const Duration(milliseconds: 120),
        pageBuilder: (dialogCtx, _, __) {
          return _AnchoredSharePopover(
            anchorRect: anchorRect,
            onDismiss: () => Navigator.of(dialogCtx).pop(),
            onEmail: () {
              Navigator.of(dialogCtx).pop();
              _launchDestination(
                buildEmailShareUri(productName: widget.productName, productUrl: productUrl),
                'Email',
              );
            },
            onPinterest: () {
              Navigator.of(dialogCtx).pop();
              _launchDestination(
                buildPinterestShareUri(
                  productName: widget.productName,
                  productUrl: productUrl,
                  imageUrl: widget.productImageUrl,
                ),
                'Pinterest',
              );
            },
            onFacebook: () {
              Navigator.of(dialogCtx).pop();
              _launchDestination(
                buildFacebookShareUri(productUrl: productUrl),
                'Facebook',
              );
            },
            onX: () {
              Navigator.of(dialogCtx).pop();
              _launchDestination(
                buildXShareUri(productName: widget.productName, productUrl: productUrl),
                'X',
              );
            },
            onCopyLink: () {
              Navigator.of(dialogCtx).pop();
              _copyLink(productUrl);
            },
          );
        },
        transitionBuilder: (ctx, animation, _, child) {
          return FadeTransition(opacity: animation, child: child);
        },
      );
    } finally {
      if (mounted) setState(() => _isMenuOpen = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Share product',
      child: Tooltip(
        message: 'Share',
        child: Material(
          key: _anchorKey,
          color: Colors.white,
          shape: const CircleBorder(
            side: BorderSide(color: Color(0xFFE5E7EB), width: 1),
          ),
          elevation: 2,
          child: InkWell(
            key: const ValueKey('product_detail_share_btn'),
            customBorder: const CircleBorder(),
            onTap: _openShareMenu,
            child: const Padding(
              padding: EdgeInsets.all(8),
              child: Icon(
                Icons.ios_share_rounded,
                size: 18,
                color: AppColors.textPrimary,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _AnchoredSharePopover extends StatelessWidget {
  final Rect anchorRect;
  final VoidCallback onDismiss;
  final VoidCallback onEmail;
  final VoidCallback onPinterest;
  final VoidCallback onFacebook;
  final VoidCallback onX;
  final VoidCallback onCopyLink;

  const _AnchoredSharePopover({
    required this.anchorRect,
    required this.onDismiss,
    required this.onEmail,
    required this.onPinterest,
    required this.onFacebook,
    required this.onX,
    required this.onCopyLink,
  });

  static const double _kPreferredMenuWidth = 216;
  static const double _kRowHeight = 46;
  static const double _kPointerHeight = 9;
  static const double _kPointerWidth = 16;
  static const double _kEdgeMargin = 10;

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    final screenSize = media.size;
    final padding = media.padding;

    final menuWidth = math.min(_kPreferredMenuWidth, screenSize.width - (_kEdgeMargin * 2));
    // 5 rows + 4 hairline dividers + 2px vertical border
    const menuBodyHeight = (_kRowHeight * 5) + 6;
    const totalPopoverHeight = menuBodyHeight + _kPointerHeight;

    // Align popover so its right side sits slightly past the share icon (Amazon-style),
    // clamped cleanly inside the viewport.
    final desiredLeft = anchorRect.center.dx - (menuWidth * 0.82);
    final clampedLeft = desiredLeft
        .clamp(
          _kEdgeMargin,
          math.max(_kEdgeMargin, screenSize.width - menuWidth - _kEdgeMargin),
        )
        .toDouble();

    final spaceBelow = screenSize.height - padding.bottom - anchorRect.bottom - _kEdgeMargin;
    final placeAbove = spaceBelow < totalPopoverHeight && (anchorRect.top - padding.top) > totalPopoverHeight;

    final double top = placeAbove
        ? math.max(padding.top + _kEdgeMargin, anchorRect.top - totalPopoverHeight - 4)
        : (anchorRect.bottom + 4)
            .clamp(
              padding.top + _kEdgeMargin,
              math.max(padding.top + _kEdgeMargin, screenSize.height - padding.bottom - totalPopoverHeight - _kEdgeMargin),
            )
            .toDouble();

    final pointerCenterX = (anchorRect.center.dx - clampedLeft)
        .clamp(
          20.0,
          math.max(20.0, menuWidth - 20.0),
        )
        .toDouble();

    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.escape): onDismiss,
      },
      child: Focus(
        autofocus: true,
        child: Stack(
          children: [
            // Full-screen transparent barrier to dismiss on outside click/tap
            Positioned.fill(
              child: GestureDetector(
                behavior: HitTestBehavior.translucent,
                onTap: onDismiss,
                child: const SizedBox.expand(),
              ),
            ),
            Positioned(
              left: clampedLeft,
              top: top,
              width: menuWidth,
              child: Material(
                key: const ValueKey('product_share_popover'),
                color: Colors.transparent,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (!placeAbove)
                      _PointerRow(
                        pointerCenterX: pointerCenterX,
                        pointingUp: true,
                        width: _kPointerWidth,
                        height: _kPointerHeight,
                      ),
                    Container(
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: const Color(0xFFD5D9D9), width: 1),
                        boxShadow: const [
                          BoxShadow(
                            color: Color(0x26000000),
                            blurRadius: 12,
                            offset: Offset(0, 4),
                          ),
                        ],
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          _ShareMenuRow(
                            key: const ValueKey('share_action_email'),
                            icon: const Icon(Icons.mail_outline_rounded, size: 22, color: Color(0xFF111111)),
                            label: 'Email',
                            onTap: onEmail,
                            trailing: Tooltip(
                              message: 'Close',
                              child: InkResponse(
                                key: const ValueKey('product_share_close_btn'),
                                onTap: onDismiss,
                                radius: 18,
                                child: const Padding(
                                  padding: EdgeInsets.all(4),
                                  child: Icon(Icons.close_rounded, size: 20, color: Color(0xFF111111)),
                                ),
                              ),
                            ),
                          ),
                          const Divider(height: 1, thickness: 1, color: Color(0xFFE7E7E7)),
                          _ShareMenuRow(
                            key: const ValueKey('share_action_pinterest'),
                            icon: const _SocialBadge(
                              backgroundColor: Color(0xFFE60023),
                              child: Text(
                                'P',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 16,
                                  fontWeight: FontWeight.w800,
                                  fontStyle: FontStyle.italic,
                                  height: 1,
                                ),
                              ),
                            ),
                            label: 'Pinterest',
                            onTap: onPinterest,
                          ),
                          const Divider(height: 1, thickness: 1, color: Color(0xFFE7E7E7)),
                          _ShareMenuRow(
                            key: const ValueKey('share_action_facebook'),
                            icon: const _SocialBadge(
                              backgroundColor: Color(0xFF1877F2),
                              child: Text(
                                'f',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 18,
                                  fontWeight: FontWeight.w800,
                                  height: 1,
                                ),
                              ),
                            ),
                            label: 'Facebook',
                            onTap: onFacebook,
                          ),
                          const Divider(height: 1, thickness: 1, color: Color(0xFFE7E7E7)),
                          _ShareMenuRow(
                            key: const ValueKey('share_action_x'),
                            icon: const _SocialBadge(
                              backgroundColor: Color(0xFF000000),
                              child: Text(
                                '𝕏',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                  height: 1,
                                ),
                              ),
                            ),
                            label: 'X',
                            onTap: onX,
                          ),
                          const Divider(height: 1, thickness: 1, color: Color(0xFFE7E7E7)),
                          _ShareMenuRow(
                            key: const ValueKey('share_action_copy_link'),
                            icon: Transform.rotate(
                              angle: -math.pi / 4,
                              child: const Icon(Icons.link_rounded, size: 22, color: Color(0xFF111111)),
                            ),
                            label: 'Copy Link',
                            onTap: onCopyLink,
                          ),
                        ],
                      ),
                    ),
                    if (placeAbove)
                      _PointerRow(
                        pointerCenterX: pointerCenterX,
                        pointingUp: false,
                        width: _kPointerWidth,
                        height: _kPointerHeight,
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ShareMenuRow extends StatelessWidget {
  final Widget icon;
  final String label;
  final VoidCallback onTap;
  final Widget? trailing;

  const _ShareMenuRow({
    super.key,
    required this.icon,
    required this.label,
    required this.onTap,
    this.trailing,
  });

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 46),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          child: Row(
            children: [
              SizedBox(width: 26, height: 26, child: Center(child: icon)),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  label,
                  style: const TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.w500,
                    color: AppColors.textPrimary,
                  ),
                ),
              ),
              if (trailing != null) trailing!,
            ],
          ),
        ),
      ),
    );
  }
}

class _SocialBadge extends StatelessWidget {
  final Color backgroundColor;
  final Widget child;

  const _SocialBadge({
    required this.backgroundColor,
    required this.child,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 24,
      height: 24,
      decoration: BoxDecoration(
        color: backgroundColor,
        shape: BoxShape.circle,
      ),
      alignment: Alignment.center,
      child: child,
    );
  }
}

class _PointerRow extends StatelessWidget {
  final double pointerCenterX;
  final bool pointingUp;
  final double width;
  final double height;

  const _PointerRow({
    required this.pointerCenterX,
    required this.pointingUp,
    required this.width,
    required this.height,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: height,
      child: CustomPaint(
        painter: _PopoverPointerPainter(
          pointerCenterX: pointerCenterX,
          pointingUp: pointingUp,
          pointerWidth: width,
        ),
      ),
    );
  }
}

class _PopoverPointerPainter extends CustomPainter {
  final double pointerCenterX;
  final bool pointingUp;
  final double pointerWidth;

  const _PopoverPointerPainter({
    required this.pointerCenterX,
    required this.pointingUp,
    required this.pointerWidth,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final halfW = pointerWidth / 2;
    final fillPaint = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.fill;
    final borderPaint = Paint()
      ..color = const Color(0xFFD5D9D9)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1;

    final path = Path();
    if (pointingUp) {
      path.moveTo(pointerCenterX - halfW, size.height + 1);
      path.lineTo(pointerCenterX, 0);
      path.lineTo(pointerCenterX + halfW, size.height + 1);
      path.close();
      canvas.drawPath(path, fillPaint);

      final borderPath = Path()
        ..moveTo(pointerCenterX - halfW, size.height)
        ..lineTo(pointerCenterX, 0)
        ..lineTo(pointerCenterX + halfW, size.height);
      canvas.drawPath(borderPath, borderPaint);
    } else {
      path.moveTo(pointerCenterX - halfW, -1);
      path.lineTo(pointerCenterX, size.height);
      path.lineTo(pointerCenterX + halfW, -1);
      path.close();
      canvas.drawPath(path, fillPaint);

      final borderPath = Path()
        ..moveTo(pointerCenterX - halfW, 0)
        ..lineTo(pointerCenterX, size.height)
        ..lineTo(pointerCenterX + halfW, 0);
      canvas.drawPath(borderPath, borderPaint);
    }
  }

  @override
  bool shouldRepaint(covariant _PopoverPointerPainter oldDelegate) {
    return oldDelegate.pointerCenterX != pointerCenterX ||
        oldDelegate.pointingUp != pointingUp ||
        oldDelegate.pointerWidth != pointerWidth;
  }
}
