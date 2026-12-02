// ignore_for_file: experimental_member_use

import 'package:flutter_test/flutter_test.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'package:tokenfront/services/ads/revenuecat_ads.dart';
import 'package:purchases_flutter/purchases_flutter.dart';

void main() {
  final sent = <Object>[];
  setUp(() {
    sent.clear();
    RevenueCatAds.sender = (event) async => sent.add(event);
  });

  BannerAd ad() => BannerAd(
    adUnitId: 'unit-1',
    size: AdSize.banner,
    request: const AdRequest(),
    listener: BannerAdListener(),
  );

  test(
    'one impression reports loaded, displayed, opened, revenue once',
    () async {
      final banner = ad();
      RevenueCatAds.loaded(banner, format: AdFormat.banner, placement: 'home');
      RevenueCatAds.impression(banner);
      RevenueCatAds.impression(banner);
      RevenueCatAds.click(banner);
      RevenueCatAds.paid(banner, 1234.6, PrecisionType.estimated, 'USD');
      RevenueCatAds.paid(banner, 99, PrecisionType.precise, 'USD');
      await pumpEventQueue();

      expect(sent.map((e) => e.runtimeType), [
        AdLoadedData,
        AdDisplayedData,
        AdOpenedData,
        AdRevenueData,
      ]);
      final revenue = sent.last as AdRevenueData;
      expect(revenue.revenueMicros, 1235); // AdMob micros pass through as-is
      expect(revenue.currency, 'USD');
      expect(revenue.precision, AdRevenuePrecision.estimated);
      expect(revenue.placement, 'home');
      expect(revenue.adUnitId, 'unit-1');
      expect({
        (sent[0] as AdLoadedData).impressionId,
        (sent[1] as AdDisplayedData).impressionId,
        (sent[2] as AdOpenedData).impressionId,
        revenue.impressionId,
      }, hasLength(1));
    },
  );

  test('a reload starts a new impression session', () async {
    final banner = ad();
    RevenueCatAds.loaded(banner, format: AdFormat.banner, placement: 'home');
    RevenueCatAds.impression(banner);
    RevenueCatAds.loaded(banner, format: AdFormat.banner, placement: 'home');
    RevenueCatAds.impression(banner);
    await pumpEventQueue();
    expect(sent.whereType<AdDisplayedData>(), hasLength(2));
  });

  test('never-loaded ads and invalid revenue are dropped', () async {
    final unloaded = ad();
    RevenueCatAds.impression(unloaded);
    RevenueCatAds.paid(unloaded, 10, PrecisionType.precise, 'USD');
    final banner = ad();
    RevenueCatAds.loaded(banner, format: AdFormat.banner, placement: 'home');
    RevenueCatAds.paid(banner, -1, PrecisionType.precise, 'USD');
    RevenueCatAds.paid(banner, double.nan, PrecisionType.precise, 'USD');
    RevenueCatAds.paid(banner, 10, PrecisionType.precise, 'usd');
    await pumpEventQueue();
    expect(sent.map((e) => e.runtimeType), [AdLoadedData]);
  });

  test('an ad that cannot describe itself never breaks loading', () async {
    final broken = _BrokenAd();
    expect(
      () => RevenueCatAds.loaded(
        broken,
        format: AdFormat.rewarded,
        placement: 'x',
      ),
      returnsNormally,
    );
    RevenueCatAds.impression(broken);
    await pumpEventQueue();
    expect(sent, isEmpty);
  });

  test('failed load reports the AdMob error code', () async {
    RevenueCatAds.failedToLoad(
      'unit-2',
      LoadAdError(3, 'com.google.android.gms.ads', 'No fill', null),
      format: AdFormat.rewarded,
      placement: 'hint_rewarded',
    );
    await pumpEventQueue();
    final failed = sent.single as AdFailedToLoadData;
    expect(failed.mediatorErrorCode, 3);
    expect(failed.adUnitId, 'unit-2');
    expect(failed.adFormat, AdFormat.rewarded);
  });

  test('a failing sender never reaches the ad flow', () async {
    RevenueCatAds.sender = (_) async => throw StateError('not configured');
    final banner = ad();
    expect(
      () => RevenueCatAds.loaded(
        banner,
        format: AdFormat.banner,
        placement: 'home',
      ),
      returnsNormally,
    );
    await pumpEventQueue();
  });
}

class _BrokenAd extends Fake implements Ad {
  @override
  String get adUnitId => 'broken';
}
