import 'package:flutter/foundation.dart';
import '../l10n/payout_strings.dart';
import '../l10n/strings.dart';
import 'rider_store.dart';

// The rider's own mobile-money payout number (`rider:payoutAccount:get|set`, docs/contracts/rider-incentives.md section 9).

/// The networks pawaPay pays to in the DRC, used when an older server sends no list.
const List<PayoutOperator> kDefaultPayoutOperators = [
  PayoutOperator('AIRTEL_COD', 'Airtel Money'),
  PayoutOperator('ORANGE_COD', 'Orange Money'),
  PayoutOperator('VODACOM_MPESA_COD', 'Vodacom M-Pesa'),
  PayoutOperator('AFRICELL_COD', 'Africell Money'),
];

class PayoutOperator {
  const PayoutOperator(this.code, this.label);
  final String code, label;
}

/// What the server answers for both events. Every field is read defensively.
class PayoutAccount {
  const PayoutAccount({this.phone, this.phoneFormatted, this.phoneMasked, this.operator, this.operatorLabel, this.predicts = false, this.operators = kDefaultPayoutOperators});

  final String? phone, phoneFormatted, phoneMasked, operator, operatorLabel;

  /// pawaPay predicts the network from the number: the chosen one is only a fallback.
  final bool predicts;
  final List<PayoutOperator> operators;

  bool get hasNumber => phone != null;

  /// What to show for the number: formatted in full (it is the rider's own), else masked.
  String? get shown => phoneFormatted ?? phoneMasked ?? phone;

  static PayoutAccount fromJson(Object? j) {
    if (j is! Map) throw const FormatException('payout account answer');
    String? text(Object? v) => v is String && v.trim().isNotEmpty ? v.trim() : null;
    final ops = <PayoutOperator>[
      if (j['operators'] is List)
        for (final o in j['operators'] as List)
          if (o is Map && text(o['code']) != null) PayoutOperator(text(o['code'])!, text(o['label']) ?? text(o['code'])!),
    ];
    return PayoutAccount(
      phone: text(j['phone']),
      phoneFormatted: text(j['phoneFormatted']),
      phoneMasked: text(j['phoneMasked']),
      operator: text(j['operator']),
      operatorLabel: text(j['operatorLabel']),
      predicts: j['predicts'] == true,
      operators: ops.isEmpty ? kDefaultPayoutOperators : ops,
    );
  }
}

/// The national part (nine digits) of a DRC mobile number typed in any usual form (`0812345678`, `+243 81 234 5678`,
/// `243812345678`, `00243...`), or null when it is not one: the first digit is 8 or 9.
String? drcNationalDigits(String input) {
  var d = input.replaceAll(RegExp(r'[\s().\-]'), '');
  if (d.startsWith('+')) d = d.substring(1);
  if (d.startsWith('00')) d = d.substring(2);
  if (d.startsWith('243')) {
    d = d.substring(3);
  } else if (d.startsWith('0')) {
    d = d.substring(1);
  } else {
    return null;
  }
  return RegExp(r'^[89]\d{8}$').hasMatch(d) ? d : null;
}

/// `+243812345678` for a valid number, else null.
String? normalizeDrcPhone(String input) {
  final n = drcNationalDigits(input);
  return n == null ? null : '+243$n';
}

/// A first suggestion of the network from the prefix (the server validates and may predict by itself).
String? guessPayoutOperator(String input) {
  final n = drcNationalDigits(input);
  if (n == null) return null;
  switch (n.substring(0, 2)) {
    case '81':
    case '82':
    case '83':
      return 'VODACOM_MPESA_COD';
    case '84':
    case '85':
    case '89':
      return 'ORANGE_COD';
    case '90':
    case '91':
      return 'AFRICELL_COD';
    case '97':
    case '98':
    case '99':
      return 'AIRTEL_COD';
  }
  return null;
}

/// How a save / remove ended: the text for the snackbar, and the field errors to show under the inputs (additive).
class PayoutOutcome {
  const PayoutOutcome.ok(this.message)
      : ok = true,
        phoneError = null,
        operatorError = null;
  const PayoutOutcome.failed(this.message, {this.phoneError, this.operatorError}) : ok = false;
  final bool ok;
  final String message;
  final String? phoneError, operatorError;
}

/// The payout number, read when the Profile opens and again on `payoutAccount:updated`. Validation and saving live here;
/// the screens only show the [PayoutOutcome].
class PayoutAccountStore extends ChangeNotifier {
  PayoutAccountStore._();
  static final PayoutAccountStore instance = PayoutAccountStore._();

  PayoutAccount? _account;
  String? _owner;

  /// The number of the signed-in rider (never a previous rider's: the store is not told about sign-out).
  PayoutAccount? get account => _owner == RiderStore.instance.user?.id ? _account : null;
  bool loading = false;
  Object? loadError;

  Future<dynamic> _ask(String event, [Map<String, dynamic>? body]) => RiderStore.instance.request(event, body);

  /// Read it again. Quiet on failure (the row says so).
  Future<void> load() async {
    if (loading) return;
    loading = true;
    notifyListeners();
    try {
      _account = PayoutAccount.fromJson(await _ask('rider:payoutAccount:get'));
      _owner = RiderStore.instance.user?.id;
      loadError = null;
    } catch (e) {
      loadError = e;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// A `payoutAccount:updated` push (finance changed it, or another phone did): read again.
  void applyPush([Object? _]) => load();

  /// Checks the form like the server does. Null when it is fine.
  PayoutOutcome? validate(String phone, String? operator, {bool predicts = false}) {
    final s = Strings.current;
    if (normalizeDrcPhone(phone) == null) return PayoutOutcome.failed(s.payoutErrPhone, phoneError: s.payoutErrPhone);
    if (operator == null && !predicts) return PayoutOutcome.failed(s.payoutErrOperator, operatorError: s.payoutErrOperator);
    return null;
  }

  /// Saves the number (and network). The outcome carries the text of the snackbar either way.
  Future<PayoutOutcome> save(String phone, String? operator) async {
    final s = Strings.current;
    final bad = validate(phone, operator, predicts: account?.predicts ?? false);
    if (bad != null) return bad;
    return _set({'phone': normalizeDrcPhone(phone), if (operator != null) 'operator': operator}, s.payoutSaved);
  }

  /// Removes the number (an empty phone, as the server reads it).
  Future<PayoutOutcome> remove() => _set({'phone': ''}, Strings.current.payoutRemoved);

  Future<PayoutOutcome> _set(Map<String, dynamic> body, String done) async {
    try {
      _account = PayoutAccount.fromJson(await _ask('rider:payoutAccount:set', body));
      _owner = RiderStore.instance.user?.id;
      loadError = null;
      notifyListeners();
      return PayoutOutcome.ok(done);
    } catch (e) {
      final text = Strings.current.errorText(e);
      return PayoutOutcome.failed(text, phoneError: _isPhoneError(text) ? text : null, operatorError: _isOperatorError(text) ? text : null);
    }
  }

  static bool _isPhoneError(String t) => t == const Strings('en').payoutErrPhone || t == const Strings('fr').payoutErrPhone;
  static bool _isOperatorError(String t) => t == const Strings('en').payoutErrOperator || t == const Strings('fr').payoutErrOperator;

  /// Sign-out: nothing of this rider may show for the next one.
  void clear() {
    _account = _owner = null;
    loading = false;
    loadError = null;
    notifyListeners();
  }
}

/// The state of the "Payout number" form: the chosen network (suggested from the prefix until the rider picks one), the field
/// errors and the busy flag. The widget only reads it and forwards taps.
class PayoutFormController extends ChangeNotifier {
  PayoutFormController(this.store, {String? phone, String? operator})
      : _operator = operator,
        _picked = operator != null,
        phone = phone ?? '';

  final PayoutAccountStore store;
  String phone;
  String? _operator;
  bool _picked;
  bool busy = false;
  String? phoneError, operatorError;

  String? get operator => _operator;
  bool get predicts => store.account?.predicts ?? false;
  List<PayoutOperator> get operators => store.account?.operators ?? kDefaultPayoutOperators;

  void phoneChanged(String v) {
    phone = v;
    phoneError = null;
    if (!_picked) _operator = guessPayoutOperator(v) ?? _operator;
    notifyListeners();
  }

  void pickOperator(String? code) {
    _operator = code;
    _picked = code != null;
    operatorError = null;
    notifyListeners();
  }

  Future<PayoutOutcome> save() => _run(() => store.save(phone, _operator));
  Future<PayoutOutcome> remove() => _run(store.remove);

  Future<PayoutOutcome> _run(Future<PayoutOutcome> Function() go) async {
    busy = true;
    phoneError = operatorError = null;
    notifyListeners();
    final r = await go();
    busy = false;
    phoneError = r.phoneError;
    operatorError = r.operatorError;
    notifyListeners();
    return r;
  }
}
