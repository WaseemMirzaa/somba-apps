import 'package:flutter/material.dart';
import '../theme/app_theme.dart';

/// Small rounded pill/badge.
class Pill extends StatelessWidget {
  final String text;
  final Color color;
  final Color textColor;
  final IconData? icon;
  final double fontSize;
  const Pill(this.text,
      {super.key,
      this.color = AppColors.primary,
      this.textColor = Colors.white,
      this.icon,
      this.fontSize = 11.5});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(100)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[Icon(icon, size: fontSize + 2, color: textColor), const SizedBox(width: 4)],
          Text(text, style: TextStyle(color: textColor, fontSize: fontSize, fontWeight: FontWeight.w700, letterSpacing: 0.1)),
        ],
      ),
    );
  }
}

/// Circular icon button (app-bar / cards).
class CircleIconButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback? onTap;
  final Color background;
  final Color color;
  const CircleIconButton({super.key, required this.icon, this.onTap, this.background = AppColors.surface, this.color = AppColors.ink});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: background,
      shape: const CircleBorder(),
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onTap,
        child: Padding(padding: const EdgeInsets.all(9), child: Icon(icon, size: 21, color: color)),
      ),
    );
  }
}

/// Section header with optional trailing action.
class SectionHeader extends StatelessWidget {
  final String title;
  final String? actionLabel;
  final VoidCallback? onAction;
  final EdgeInsets padding;
  const SectionHeader(this.title, {super.key, this.actionLabel, this.onAction, this.padding = const EdgeInsets.fromLTRB(20, 20, 12, 10)});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: padding,
      child: Row(children: [
        Expanded(child: Text(title, style: Theme.of(context).textTheme.titleLarge)),
        if (actionLabel != null)
          TextButton(
            onPressed: onAction,
            style: TextButton.styleFrom(foregroundColor: AppColors.primary),
            // Size on the Text, not the button's textStyle (that would drop the theme font).
            child: Text(actionLabel!, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
          ),
      ]),
    );
  }
}

/// AppBar with a circular back button.
PreferredSizeWidget backAppBar(BuildContext context, String title, {List<Widget>? actions}) {
  return AppBar(
    titleSpacing: 4,
    leading: Padding(
      padding: const EdgeInsets.all(8),
      child: CircleIconButton(icon: Icons.arrow_back_rounded, onTap: () => Navigator.of(context).maybePop()),
    ),
    title: Text(title),
    actions: actions,
  );
}

/// Full-width primary button. Label only: [icon] stays null on Save / Submit /
/// Continue-style actions. While [busy] the label becomes a same-height spinner.
class PrimaryButton extends StatelessWidget {
  final String label;
  final IconData? icon;
  final VoidCallback? onPressed;
  final bool busy;
  const PrimaryButton(this.label, {super.key, this.icon, this.onPressed, this.busy = false});
  @override
  Widget build(BuildContext context) => SizedBox(
        width: double.infinity,
        child: FilledButton(
          onPressed: busy ? null : (onPressed ?? () {}),
          child: busy
              ? const ButtonSpinner()
              : Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                  if (icon != null) ...[Icon(icon, size: 20), const SizedBox(width: 8)],
                  Text(label),
                ]),
        ),
      );
}

/// A button label kept on one line: a long label (French, a price, large text) shrinks to fit rather than wrapping.
class ButtonLabel extends StatelessWidget {
  final String text;
  const ButtonLabel(this.text, {super.key});
  @override
  Widget build(BuildContext context) => FittedBox(fit: BoxFit.scaleDown, child: Text(text, maxLines: 1));
}

/// Replaces a button's label while its action runs: label height, in the button's text colour.
class ButtonSpinner extends StatelessWidget {
  const ButtonSpinner({super.key});
  @override
  Widget build(BuildContext context) => SizedBox(
        height: 22,
        width: 22,
        child: CircularProgressIndicator(strokeWidth: 2.4, color: DefaultTextStyle.of(context).style.color),
      );
}

/// Rounded white card container.
class SurfaceCard extends StatelessWidget {
  final Widget child;
  final EdgeInsets padding;
  final VoidCallback? onTap;
  const SurfaceCard({super.key, required this.child, this.padding = const EdgeInsets.all(16), this.onTap});

  @override
  Widget build(BuildContext context) {
    final content = Container(
      padding: padding,
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(20), boxShadow: AppShadow.card),
      child: child,
    );
    if (onTap == null) return content;
    return Material(
      color: Colors.transparent,
      child: InkWell(borderRadius: BorderRadius.circular(20), onTap: onTap, child: content),
    );
  }
}

/// Small pill on the sign-in header that switches the language. [label] names
/// the language it switches TO, written in that language.
class LanguageToggle extends StatelessWidget {
  final String label;
  final VoidCallback onTap;
  const LanguageToggle({super.key, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) => Material(
        color: Colors.white.withValues(alpha: 0.2),
        shape: const StadiumBorder(),
        child: InkWell(
          customBorder: const StadiumBorder(),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              const Icon(Icons.translate_rounded, color: Colors.white, size: 18),
              const SizedBox(width: 6),
              Text(label, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
            ]),
          ),
        ),
      );
}

/// The app's one way to tell the rider an outcome (a completed action or a handled failure): a floating snackbar
/// that replaces the one on screen.
void showSnack(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

/// The KOMORIKO rider app icon (white bag on navy) as a rounded in-app mark.
class RiderBrandMark extends StatelessWidget {
  final double size;
  final double radius;
  const RiderBrandMark({super.key, required this.size, required this.radius});

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'KOMORIKO',
        image: true,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(radius),
          child: Image.asset('assets/brand/logo.png', width: size, height: size, fit: BoxFit.cover, excludeFromSemantics: true),
        ),
      );
}
