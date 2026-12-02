// RevenueCat's ad-tracking API is marked experimental in purchases_flutter.
// ignore_for_file: experimental_member_use

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'package:purchases_flutter/purchases_flutter.dart';

typedef RevenueCatAdSender = Future<void> Function(Object event);

/// Mirrors real AdMob callbacks to RevenueCat's Ads charts (loaded, displayed,
/// opened, revenue, failed to load). Manual AdTracker integration, because
/// RevenueCat's AdMob adapter only supports google_mobile_ads 8.x.
///
/// Every call is fire-and-forget: it never throws into ad or game flow and
/// sends nothing until Purchases is configured (e.g. a build without a key).
class RevenueCatAds {
  RevenueCatAds._();

  static final _sessions = Expando<_Session>();
  static var _sequence = 0;

  @visibleForTesting
  static RevenueCatAdSender sender = _sendToRevenueCat;

  /// Call from onAdLoaded. Starts one impression session per load (a banner
  /// refresh is a new load) and wires full-screen ads' paid event.
  static void loaded(
    Ad ad, {
    required AdFormat format,
    required String placement,
  }) {
    try {
      _startSession(ad, format, placement);
    } catch (error) {
      // An ad object that cannot describe itself must not break the ad flow.
      if (kDebugMode) debugPrint('RevenueCat ad event skipped: $error');
    }
  }

  static void _startSession(Ad ad, AdFormat format, String placement) {
    final info = ad.responseInfo;
    final session = _Session(
      format: format,
      placement: placement,
      adUnitId: ad.adUnitId,
      impressionId:
          info?.responseId ??
          '${DateTime.now().microsecondsSinceEpoch}-${_sequence++}',
      networkName:
          info?.loadedAdapterResponseInfo?.adSourceName ??
          info?.mediationAdapterClassName,
    );
    _sessions[ad] = session;
    if (ad is AdWithoutView) ad.onPaidEvent = paid;
    _fire(
      AdLoadedData(
        mediatorName: AdMediatorName.adMob,
        adFormat: format,
        placement: placement,
        adUnitId: session.adUnitId,
        impressionId: session.impressionId,
        networkName: session.networkName,
      ),
    );
  }

  /// onAdImpression
  static void impression(Ad ad) {
    final s = _sessions[ad];
    if (s == null || s.displayed) return;
    s.displayed = true;
    _fire(
      AdDisplayedData(
        mediatorName: AdMediatorName.adMob,
        adFormat: s.format,
        placement: s.placement,
        adUnitId: s.adUnitId,
        impressionId: s.impressionId,
        networkName: s.networkName,
      ),
    );
  }

  /// onAdClicked
  static void click(Ad ad) {
    final s = _sessions[ad];
    if (s == null || s.opened) return;
    s.opened = true;
    _fire(
      AdOpenedData(
        mediatorName: AdMediatorName.adMob,
        adFormat: s.format,
        placement: s.placement,
        adUnitId: s.adUnitId,
        impressionId: s.impressionId,
        networkName: s.networkName,
      ),
    );
  }

  /// onPaidEvent. Google already reports MICROS: never multiply by 1e6 again.
  static void paid(
    Ad ad,
    double valueMicros,
    PrecisionType precision,
    String currencyCode,
  ) {
    final s = _sessions[ad];
    if (s == null ||
        s.paid ||
        !valueMicros.isFinite ||
        valueMicros < 0 ||
        !RegExp(r'^[A-Z]{3}$').hasMatch(currencyCode)) {
      return;
    }
    s.paid = true;
    _fire(
      AdRevenueData(
        mediatorName: AdMediatorName.adMob,
        adFormat: s.format,
        placement: s.placement,
        adUnitId: s.adUnitId,
        impressionId: s.impressionId,
        networkName: s.networkName,
        revenueMicros: valueMicros.round(),
        currency: currencyCode,
        precision: switch (precision) {
          PrecisionType.precise => AdRevenuePrecision.exact,
          PrecisionType.estimated => AdRevenuePrecision.estimated,
          PrecisionType.publisherProvided =>
            AdRevenuePrecision.publisherDefined,
          PrecisionType.unknown => AdRevenuePrecision.unknown,
        },
      ),
    );
  }

  /// onAdFailedToLoad
  static void failedToLoad(
    String adUnitId,
    LoadAdError error, {
    required AdFormat format,
    required String placement,
  }) => _fire(
    AdFailedToLoadData(
      mediatorName: AdMediatorName.adMob,
      adFormat: format,
      placement: placement,
      adUnitId: adUnitId,
      mediatorErrorCode: error.code,
    ),
  );

  static void _fire(Object event) => unawaited(_safely(event));

  static Future<void> _safely(Object event) async {
    try {
      await sender(event);
    } catch (error) {
      if (kDebugMode) debugPrint('RevenueCat ad event skipped: $error');
    }
  }

  static Future<void> _sendToRevenueCat(Object event) async {
    if (!await Purchases.isConfigured) return;
    final tracker = Purchases.adTracker;
    switch (event) {
      case AdLoadedData data:
        await tracker.trackAdLoaded(data);
      case AdDisplayedData data:
        await tracker.trackAdDisplayed(data);
      case AdOpenedData data:
        await tracker.trackAdOpened(data);
      case AdRevenueData data:
        await tracker.trackAdRevenue(data);
      case AdFailedToLoadData data:
        await tracker.trackAdFailedToLoad(data);
    }
  }
}

class _Session {
  _Session({
    required this.format,
    required this.placement,
    required this.adUnitId,
    required this.impressionId,
    this.networkName,
  });
  final AdFormat format;
  final String placement, adUnitId, impressionId;
  final String? networkName;
  bool displayed = false, opened = false, paid = false;
}
