import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:purchases_flutter/purchases_flutter.dart';
import 'billing_controller.dart';
import 'remove_ads_billing.dart';

/// RevenueCat-backed implementation of [BillingController].
///
/// Integrates with the RevenueCat SDK for handling in-app purchases,
/// entitlements (`ads_removed`), and restoration, matching the application's
/// existing billing controller contract.
class RevenueCatBillingController extends BillingController {
  RevenueCatBillingController({
    this.apiKey = 'goog_ddbVdutvGkNppLcstaUYKJfnUXm',
    this.entitlementId = 'ads_removed',
    this.packageId = 'tokenfront_remove_ads',
  }) : super.unavailable();

  final String apiKey;
  final String entitlementId;
  final String packageId;

  Package? _package;
  bool _initialized = false;
  bool _busy = false;
  BillingState _state = BillingState.idle;
  bool _removeAds = false;
  bool _disposed = false;
  String? _cachedPrice;

  @override
  bool get configured => true;

  @override
  BillingState get state => configured ? _state : BillingState.unavailable;

  @override
  bool get removeAds => !_disposed && _removeAds;

  @override
  bool get signedIn => true;

  @override
  bool get busy => _busy;

  @override
  String? get localizedPrice => _package?.storeProduct.priceString ?? _cachedPrice;

  @override
  bool get deletionCleanupPending => false;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  void _updateFromCustomerInfo(CustomerInfo customerInfo) {
    if (_disposed) return;
    final entitlement = customerInfo.entitlements.all[entitlementId];
    final active = entitlement?.isActive ?? false;
    _removeAds = active;
    if (_removeAds) {
      _state = BillingState.entitled;
    } else if (_state == BillingState.entitled || _state == BillingState.idle) {
      _state = BillingState.ready;
    }
    _notify();
  }

  Future<void> _fetchOfferings() async {
    try {
      final offerings = await Purchases.getOfferings();
      final current = offerings.current;
      if (current != null) {
        _package = current.getPackage(packageId) ??
            current.lifetime ??
            (current.availablePackages.isNotEmpty
                ? current.availablePackages.first
                : null);
        if (_package != null) {
          _cachedPrice = _package!.storeProduct.priceString;
        }
      }
    } catch (e) {
      debugPrint('RevenueCat: Failed to fetch offerings: $e');
    }
  }

  @override
  Future<void> initialize() async {
    if (_initialized || _disposed) return;
    _initialized = true;

    try {
      if (kDebugMode) {
        await Purchases.setLogLevel(LogLevel.debug);
      }
      await Purchases.configure(PurchasesConfiguration(apiKey));

      Purchases.addCustomerInfoUpdateListener((customerInfo) {
        _updateFromCustomerInfo(customerInfo);
      });

      final initialInfo = await Purchases.getCustomerInfo();
      _updateFromCustomerInfo(initialInfo);

      await _fetchOfferings();
    } catch (e) {
      debugPrint('RevenueCat initialization error: $e');
      _state = BillingState.error;
    }

    _notify();
  }

  @override
  Future<void> refresh() async {
    if (_disposed || _busy) return;
    _busy = true;
    _notify();

    try {
      final customerInfo = await Purchases.getCustomerInfo();
      _updateFromCustomerInfo(customerInfo);
      await _fetchOfferings();
    } catch (e) {
      debugPrint('RevenueCat refresh error: $e');
      if (!_removeAds) {
        _state = BillingState.error;
      }
    } finally {
      _busy = false;
      _notify();
    }
  }

  @override
  Future<bool> buy() async {
    if (_disposed || _busy || _removeAds) return false;
    _busy = true;
    _state = BillingState.pending;
    _notify();

    try {
      if (_package == null) {
        await _fetchOfferings();
      }
      final packageToPurchase = _package;
      if (packageToPurchase == null) {
        _state = BillingState.error;
        return false;
      }

      final purchaseResult = await Purchases.purchase(
        PurchaseParams.package(packageToPurchase),
      );

      _updateFromCustomerInfo(purchaseResult.customerInfo);
      return _removeAds;
    } catch (e) {
      if (e is PlatformException) {
        final errorCode = PurchasesErrorHelper.getErrorCode(e);
        if (errorCode == PurchasesErrorCode.purchaseCancelledError) {
          _state = _removeAds ? BillingState.entitled : BillingState.canceled;
          return false;
        }
      }
      debugPrint('RevenueCat buy error: $e');
      _state = BillingState.error;
      return false;
    } finally {
      _busy = false;
      _notify();
    }
  }

  @override
  Future<void> restore() async {
    if (_disposed || _busy) return;
    _busy = true;
    _state = BillingState.verifying;
    _notify();

    try {
      final customerInfo = await Purchases.restorePurchases();
      _updateFromCustomerInfo(customerInfo);
      if (!_removeAds) {
        _state = BillingState.ready;
      }
    } catch (e) {
      debugPrint('RevenueCat restore error: $e');
      _state = BillingState.error;
    } finally {
      _busy = false;
      _notify();
    }
  }

  @override
  Future<void> signIn() async {
    await refresh();
  }

  @override
  Future<void> logout() async {
    try {
      await Purchases.logOut();
      final info = await Purchases.getCustomerInfo();
      _updateFromCustomerInfo(info);
    } catch (e) {
      debugPrint('RevenueCat logout error: $e');
    }
  }

  @override
  Future<AccountDeletionResult> deleteAccount() async {
    return AccountDeletionResult.deleted;
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
