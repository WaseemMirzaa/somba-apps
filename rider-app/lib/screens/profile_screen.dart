import 'package:flutter/material.dart';
import '../l10n/notification_text.dart';
import '../l10n/incentive_strings.dart' show IncentiveStrings;
import '../l10n/payout_strings.dart';
import '../services/payout_account_store.dart';
import 'more/rider_auth.dart' show RiderField;
import '../l10n/shift_strings.dart';
import '../l10n/strings.dart';
import '../services/models.dart';
import '../services/notification_sound.dart';
import '../services/rider_store.dart';
import '../services/support_store.dart';
import '../l10n/compliance_strings.dart';
import '../services/compliance_store.dart';
import 'account_screen.dart';
import 'documents_screen.dart';
import 'shift_screen.dart';
import 'vehicle_screen.dart';
import 'support_screen.dart';
import '../theme/app_theme.dart';
import '../widgets/notifications_off_row.dart';
import '../widgets/ui.dart';

class ProfileScreen extends StatelessWidget {
  final Locale locale;
  final ValueChanged<Locale> onLocaleChanged;
  final VoidCallback? onLogout;
  const ProfileScreen({super.key, required this.locale, required this.onLocaleChanged, this.onLogout});

  static String _initials(String name) {
    final p = name.trim().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).toList();
    if (p.isEmpty) return '?';
    return (p.length == 1 ? p[0].substring(0, p[0].length >= 2 ? 2 : 1) : '${p[0][0]}${p[1][0]}').toUpperCase();
  }

  @override
  Widget build(BuildContext context) {
    final store = RiderStore.instance;
    final top = MediaQuery.of(context).padding.top;
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final s = Strings.of(context);
        final u = store.user;
        return ListView(padding: EdgeInsets.zero, children: [
          Container(
            padding: EdgeInsets.fromLTRB(20, top + 24, 20, 26),
            decoration: const BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.vertical(bottom: Radius.circular(28))),
            child: Row(children: [
              CircleAvatar(radius: 32, backgroundColor: Colors.white, child: Text(_initials(u?.name ?? ''), style: const TextStyle(color: AppColors.primary, fontWeight: FontWeight.w800, fontSize: 22))),
              const SizedBox(width: 16),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(u?.name ?? '', style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w800)),
                  const SizedBox(height: 2),
                  Text(u?.email ?? '', style: TextStyle(color: Colors.white.withValues(alpha: 0.85), fontSize: 13)),
                  if ((u?.phone ?? '').isNotEmpty) Text(u!.phone!, style: TextStyle(color: Colors.white.withValues(alpha: 0.85), fontSize: 13)),
                ]),
              ),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SurfaceCard(
                child: Row(children: [
                  const Icon(Icons.translate_rounded, color: AppColors.primary),
                  const SizedBox(width: 12),
                  Expanded(child: Text(s.language, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14.5))),
                  SegmentedButton<String>(
                    showSelectedIcon: false,
                    style: SegmentedButton.styleFrom(visualDensity: VisualDensity.compact, selectedBackgroundColor: AppColors.primary, selectedForegroundColor: Colors.white),
                    segments: const [ButtonSegment(value: 'en', label: Text('EN')), ButtonSegment(value: 'fr', label: Text('FR'))],
                    selected: {locale.languageCode},
                    onSelectionChanged: (v) => onLocaleChanged(Locale(v.first)),
                  ),
                ]),
              ),
              const SizedBox(height: 12),
              _AccountEntry(
                key: const ValueKey('edit-profile-entry'),
                icon: Icons.badge_outlined,
                title: s.editProfile,
                subtitle: s.editProfileSub,
                route: kEditProfileRoute,
                screen: const EditProfileScreen(),
              ),
              const SizedBox(height: 12),
              _AccountEntry(
                key: const ValueKey('change-password-entry'),
                icon: Icons.lock_outline_rounded,
                title: s.changePassword,
                subtitle: s.changePasswordSub,
                route: kChangePasswordRoute,
                screen: const ChangePasswordScreen(),
              ),
              const SizedBox(height: 12),
              _AccountEntry(
                key: const ValueKey('shift-entry'),
                icon: Icons.schedule_rounded,
                title: s.shiftTitle,
                subtitle: s.shiftEntrySub,
                route: kShiftRoute,
                screen: const ShiftScreen(),
              ),
              const SizedBox(height: 12),
              _WhereIWork(assignment: store.assignment),
              const SizedBox(height: 12),
              const _SupportEntry(),
              const SizedBox(height: 12),
              _AccountEntry(
                key: const ValueKey('vehicle-entry'),
                icon: Icons.two_wheeler_rounded,
                title: s.vehicleTitle,
                subtitle: s.vehicleSub,
                route: kVehicleRoute,
                screen: const RiderVehicleScreen(),
              ),
              const SizedBox(height: 12),
              const _DocumentsEntry(),
              const SizedBox(height: 12),
              const _PayoutEntry(),
              const SizedBox(height: 12),
              const NotificationsOffRow(),
              ListenableBuilder(
                listenable: NotificationSound.instance,
                builder: (context, _) => SurfaceCard(
                  child: Row(children: [
                    Icon(NotificationSound.instance.enabled ? Icons.volume_up_rounded : Icons.volume_off_rounded, color: AppColors.primary),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(s.soundTitle, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14.5)),
                        Text(s.soundSub, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.3)),
                      ]),
                    ),
                    Switch(
                      key: const ValueKey('sound-switch'),
                      value: NotificationSound.instance.enabled,
                      activeThumbColor: AppColors.primary,
                      onChanged: NotificationSound.instance.setEnabled,
                    ),
                  ]),
                ),
              ),
              const SizedBox(height: 18),
              Text(store.unreadCount > 0 ? s.notificationsNew(store.unreadCount) : s.notifications, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
              const SizedBox(height: 10),
              if (store.notifications.isEmpty)
                SurfaceCard(child: Text(s.notificationsNone, style: const TextStyle(color: AppColors.muted)))
              else
                for (final n in store.notifications.take(15))
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: SurfaceCard(
                      // A task notice opens the task, a support notice its ticket; the rest just mark it read.
                      onTap: n.type == 'task' || n.type == 'delivery' || n.type == 'support'
                          ? () => store.openNotice(type: n.type, entityId: n.entityId, notificationId: n.id)
                          : n.read
                              ? null
                              : () => store.markRead(n.id),
                      padding: const EdgeInsets.all(14),
                      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(displayNotice(s, title: n.title, body: n.body, titleFr: n.titleFr, bodyFr: n.bodyFr).$1,
                                style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13.5)),
                            const SizedBox(height: 2),
                            Text(displayNotice(s, title: n.title, body: n.body, titleFr: n.titleFr, bodyFr: n.bodyFr).$2, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.3)),
                          ]),
                        ),
                        if (!n.read) Container(margin: const EdgeInsets.only(left: 8, top: 4), height: 8, width: 8, decoration: const BoxDecoration(color: AppColors.primary, shape: BoxShape.circle)),
                      ]),
                    ),
                  ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton(
                  key: const ValueKey('sign-out'),
                  onPressed: () async {
                    await store.logout();
                    onLogout?.call();
                  },
                  style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger, side: const BorderSide(color: AppColors.danger)),
                  child: Text(s.signOut),
                ),
              ),
            ]),
          ),
        ]);
      },
    );
  }
}

/// A row that opens one of the account screens (edit profile, change password).
class _AccountEntry extends StatelessWidget {
  const _AccountEntry({super.key, required this.icon, required this.title, required this.subtitle, required this.route, required this.screen});
  final IconData icon;
  final String title, subtitle, route;
  final Widget screen;

  @override
  Widget build(BuildContext context) => SurfaceCard(
        onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(settings: RouteSettings(name: route), builder: (_) => screen)),
        child: Row(children: [
          Icon(icon, color: AppColors.primary),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5)),
              const SizedBox(height: 2),
              Text(subtitle, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.3)),
            ]),
          ),
          const Icon(Icons.chevron_right_rounded, color: AppColors.faint),
        ]),
      );
}

/// The home warehouse (name, city, address): its staff assign the rider's tasks.
class _WhereIWork extends StatelessWidget {
  final RiderAssignment? assignment;
  const _WhereIWork({required this.assignment});

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final a = assignment;
    return SurfaceCard(
      key: const ValueKey('where-i-work'),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Icon(Icons.warehouse_rounded, color: AppColors.primary),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(s.homeWarehouse, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
            const SizedBox(height: 2),
            Text(
              a == null ? '…' : (a.hasHub ? [a.hubName, a.hubCity].whereType<String>().join(' · ') : s.noWarehouse),
              style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5),
            ),
            if (a?.hubAddress != null) ...[
              const SizedBox(height: 2),
              Text(a!.hubAddress!, key: const ValueKey('warehouse-address'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.3)),
            ],
            if (a != null && a.hasHub) ...[
              const SizedBox(height: 6),
              Text(s.warehouseAssigns, style: const TextStyle(color: AppColors.faint, fontSize: 12)),
            ],
            if (a?.coverage != null) _coverage(s, a!.coverage!),
          ]),
        ),
      ]),
    );
  }
}

/// The areas the warehouse covers (read-only), named in the rider's language; a long list shows the first few.
Widget _coverage(Strings s, List<CoverageArea> areas) {
  const shown = 8;
  return Padding(
    key: const ValueKey('warehouse-coverage'),
    padding: const EdgeInsets.only(top: 12),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(s.coverageTitle, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
      const SizedBox(height: 6),
      if (areas.isEmpty)
        Text(s.coverageNone, key: const ValueKey('coverage-none'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5))
      else
        Wrap(spacing: 6, runSpacing: 6, children: [
          for (final a in areas.take(shown)) _AreaChip(a.nameFor(s.lang), key: ValueKey('coverage-${a.id}')),
          if (areas.length > shown) _AreaChip(s.coverageMore(areas.length - shown), key: const ValueKey('coverage-more'), muted: true),
        ]),
    ]),
  );
}

class _AreaChip extends StatelessWidget {
  const _AreaChip(this.text, {super.key, this.muted = false});
  final String text;
  final bool muted;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 220),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
          decoration: BoxDecoration(color: (muted ? AppColors.muted : AppColors.primary).withValues(alpha: 0.10), borderRadius: BorderRadius.circular(100)),
          child: Text(text,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: muted ? AppColors.muted : AppColors.primary, fontSize: 12, fontWeight: FontWeight.w700)),
        ),
      );
}

/// The way into support, with the unread count.
class _SupportEntry extends StatelessWidget {
  const _SupportEntry();

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return ListenableBuilder(
      listenable: SupportStore.instance,
      builder: (context, _) {
        final unread = SupportStore.instance.unread;
        return SurfaceCard(
          key: const ValueKey('support-entry'),
          onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(settings: const RouteSettings(name: kSupportRoute), builder: (_) => const SupportScreen())),
          child: Row(children: [
            const Icon(Icons.support_agent_rounded, color: AppColors.primary),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(s.support, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5)),
                const SizedBox(height: 2),
                Text(s.supportSub, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.3)),
              ]),
            ),
            if (unread > 0) ...[
              const SizedBox(width: 8),
              Pill(unread == 1 ? s.supportUnreadOne : s.supportUnreadMany(unread), key: const ValueKey('support-unread'), color: AppColors.primary, textColor: Colors.white),
            ],
          ]),
        );
      },
    );
  }
}

/// The way into the rider's documents, with a reminder when one has expired or expires within 30 days (a reminder only).
class _DocumentsEntry extends StatefulWidget {
  const _DocumentsEntry();
  @override
  State<_DocumentsEntry> createState() => _DocumentsEntryState();
}

class _DocumentsEntryState extends State<_DocumentsEntry> {
  // The store is read once the socket is ready (RiderStore), so the reminder shows without this row asking for anything.
  final _store = ComplianceStore.instance;

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return ListenableBuilder(
      listenable: _store,
      builder: (context, _) => SurfaceCard(
        key: const ValueKey('documents-entry'),
        onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(settings: const RouteSettings(name: kDocumentsRoute), builder: (_) => const RiderDocumentsScreen())),
        child: Row(children: [
          const Icon(Icons.folder_copy_outlined, color: AppColors.primary),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(s.docTitle, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5)),
              const SizedBox(height: 2),
              Text(s.docSub, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.3)),
            ]),
          ),
          if (_store.hasWarnings) ...[
            const SizedBox(width: 8),
            Pill(s.docAttention, key: const ValueKey('documents-attention'), color: AppColors.accent, textColor: AppColors.ink),
          ],
          const SizedBox(width: 4),
          const Icon(Icons.chevron_right_rounded, color: AppColors.faint),
        ]),
      ),
    );
  }
}

/// "Payout number": the mobile-money number the incentive is sent to (or "Not set"), with a way to edit it.
class _PayoutEntry extends StatefulWidget {
  const _PayoutEntry();
  @override
  State<_PayoutEntry> createState() => _PayoutEntryState();
}

class _PayoutEntryState extends State<_PayoutEntry> {
  final _store = PayoutAccountStore.instance;

  @override
  void initState() {
    super.initState();
    RiderStore.instance.addListener(_readWhenReady);
    _readWhenReady();
  }

  @override
  void dispose() {
    RiderStore.instance.removeListener(_readWhenReady);
    super.dispose();
  }

  // Read once the socket is ready (and again after a sign-in as someone else); a failed read is retried by the row's button.
  void _readWhenReady() {
    final r = RiderStore.instance;
    if (r.status == ConnStatus.connected && _store.account == null && !_store.loading && _store.loadError == null) _store.load();
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return ListenableBuilder(
      listenable: _store,
      builder: (context, _) {
        final a = _store.account;
        final failed = a == null && _store.loadError != null;
        final value = a == null ? (failed ? s.payoutLoadFailed : '…') : (a.hasNumber ? a.shown! : s.payoutNotSet);
        final network = a?.operatorLabel;
        return SurfaceCard(
          key: const ValueKey('payout-entry'),
          onTap: a == null ? null : () => Navigator.of(context).push(MaterialPageRoute<void>(settings: const RouteSettings(name: 'payout-number'), builder: (_) => const PayoutNumberScreen())),
          child: Row(children: [
            const Icon(Icons.account_balance_wallet_outlined, color: AppColors.primary),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(s.payoutTitle, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5)),
                const SizedBox(height: 2),
                Text(value, key: const ValueKey('payout-value'), style: TextStyle(color: failed ? AppColors.danger : AppColors.ink, fontSize: 13.5, fontWeight: FontWeight.w600)),
                if (network != null) Text(network, key: const ValueKey('payout-network'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
              ]),
            ),
            if (failed)
              TextButton(key: const ValueKey('payout-retry'), onPressed: _store.load, child: Text(Strings.of(context).earnRetry))
            else if (a != null)
              TextButton(
                key: const ValueKey('payout-edit'),
                onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(settings: const RouteSettings(name: 'payout-number'), builder: (_) => const PayoutNumberScreen())),
                child: Text(a.hasNumber ? s.payoutEdit : s.payoutAdd),
              ),
          ]),
        );
      },
    );
  }
}

/// Edit the payout number: the phone, the network (a fallback when the number tells it) and Save / Remove. Outcomes are said in
/// a snackbar; field errors are shown as well. The logic is in [PayoutFormController].
class PayoutNumberScreen extends StatefulWidget {
  const PayoutNumberScreen({super.key});
  @override
  State<PayoutNumberScreen> createState() => _PayoutNumberScreenState();
}

class _PayoutNumberScreenState extends State<PayoutNumberScreen> {
  late final PayoutFormController _form;
  late final TextEditingController _phone;

  @override
  void initState() {
    super.initState();
    final a = PayoutAccountStore.instance.account;
    _form = PayoutFormController(PayoutAccountStore.instance, phone: a?.phone, operator: a?.operator);
    _phone = TextEditingController(text: a?.phoneFormatted ?? a?.phone ?? '');
  }

  @override
  void dispose() {
    _phone.dispose();
    _form.dispose();
    super.dispose();
  }

  Future<void> _finish(Future<PayoutOutcome> run) async {
    final r = await run;
    if (!mounted) return;
    showSnack(context, r.message);
    if (r.ok) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return Scaffold(
      appBar: backAppBar(context, s.payoutTitle),
      body: ListenableBuilder(
        listenable: _form,
        builder: (context, _) => ListView(padding: const EdgeInsets.fromLTRB(20, 12, 20, 32), keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, children: [
          Text(s.payoutSub, style: const TextStyle(color: AppColors.muted, fontSize: 13, height: 1.35)),
          const SizedBox(height: 16),
          RiderField(
            fieldKey: const ValueKey('payout-phone'),
            label: s.payoutPhone,
            hint: '+243 81 234 5678',
            icon: Icons.phone_outlined,
            controller: _phone,
            keyboard: TextInputType.phone,
            autocorrect: false,
            action: TextInputAction.done,
            errorText: _form.phoneError,
            onChanged: _form.phoneChanged,
          ),
          const SizedBox(height: 16),
          Text(s.payoutNetwork, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: AppColors.inkSoft)),
          const SizedBox(height: 6),
          DropdownButtonFormField<String>(
            key: ValueKey('payout-operator-${_form.operator}'),
            initialValue: _form.operators.any((o) => o.code == _form.operator) ? _form.operator : null,
            isExpanded: true,
            hint: Text(s.payoutNetworkChoose),
            decoration: InputDecoration(errorText: _form.operatorError, helperText: _form.predicts ? s.payoutNetworkAuto : null, helperMaxLines: 2, errorMaxLines: 2),
            items: [for (final o in _form.operators) DropdownMenuItem(value: o.code, child: Text(o.label))],
            onChanged: _form.busy ? null : _form.pickOperator,
          ),
          const SizedBox(height: 26),
          PrimaryButton(s.save, key: const ValueKey('payout-save'), busy: _form.busy, onPressed: () => _finish(_form.save())),
          if (PayoutAccountStore.instance.account?.hasNumber ?? false) ...[
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton(
                key: const ValueKey('payout-remove'),
                onPressed: _form.busy ? null : () => _finish(_form.remove()),
                style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger, side: const BorderSide(color: AppColors.danger)),
                child: Text(s.payoutRemove),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}
