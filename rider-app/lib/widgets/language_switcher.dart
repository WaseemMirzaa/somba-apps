import 'package:flutter/material.dart';
import '../l10n/strings.dart';
import '../theme/app_theme.dart';

/// Where the switcher sits: on a plain surface (Profile) or on the blue brand header (sign-in, Work).
enum LanguageSwitcherTone { surface, onBrand }

/// The one EN | FR capsule: a segmented pill whose selected side is filled. It is the same look as the customer app's
/// switcher and the same widget on every rider screen that offers it, so they cannot drift apart. It reads the language
/// in use from [Strings] and changes it through [Strings.setLang]; tapping the language already in use does nothing.
/// Labels are the language codes, which read the same in both languages.
class LanguageSwitcher extends StatelessWidget {
  final LanguageSwitcherTone tone;
  const LanguageSwitcher({super.key, this.tone = LanguageSwitcherTone.surface});

  static const _codes = ['en', 'fr'];
  static const _names = {'en': 'English', 'fr': 'Français'};
  // Touch target: at least 44 tall (the pill is 36 plus the 4 of padding above and below it).
  static const double _segHeight = 36;
  static const double _segMinWidth = 46;

  @override
  Widget build(BuildContext context) {
    final current = Strings.of(context).lang;
    final onBrand = tone == LanguageSwitcherTone.onBrand;
    final track = onBrand ? Colors.white.withValues(alpha: 0.18) : AppColors.surface;
    final border = onBrand ? Colors.white.withValues(alpha: 0.35) : AppColors.line;
    return Semantics(
      container: true,
      label: 'Language',
      child: Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(color: track, borderRadius: BorderRadius.circular(999), border: Border.all(color: border)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          for (final code in _codes) _segment(code, selected: current == code, onBrand: onBrand),
        ]),
      ),
    );
  }

  Widget _segment(String code, {required bool selected, required bool onBrand}) {
    final fill = selected ? (onBrand ? Colors.white : AppColors.primary) : Colors.transparent;
    final text = selected ? (onBrand ? AppColors.primary : Colors.white) : (onBrand ? Colors.white : AppColors.inkSoft);
    return Semantics(
      button: true,
      selected: selected,
      label: _names[code],
      excludeSemantics: true,
      child: Material(
        color: fill,
        shape: const StadiumBorder(),
        child: InkWell(
          key: ValueKey('lang-switch-$code'),
          customBorder: const StadiumBorder(),
          onTap: selected ? null : () => Strings.setLang(code),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: _segHeight, minWidth: _segMinWidth),
            child: Center(
              child: Text(code.toUpperCase(), style: TextStyle(color: text, fontWeight: FontWeight.w800, fontSize: 13, letterSpacing: 0.4)),
            ),
          ),
        ),
      ),
    );
  }
}
