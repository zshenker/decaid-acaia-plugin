// SPDX-License-Identifier: GPL-3.0-or-later
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:reaprime/src/controllers/scale_controller.dart';
import 'package:reaprime/src/models/device/device.dart';
import 'package:reaprime/src/models/device/scale.dart';
import 'package:reaprime/src/plugins/plugin_ble_registry.dart';
import 'package:reaprime/src/plugins/plugin_manager.dart';
import 'package:reaprime/src/plugins/plugin_manifest.dart';

import '../helpers/plugin_ble_fixture.dart';
import 'plugin_test_helpers.dart';

final _pluginDir = Platform.environment['ACAIA_PLUGIN_DIR']!;

const _ipsService = '00001820-0000-1000-8000-00805f9b34fb';
const _ipsCharacteristic = '00002a80-0000-1000-8000-00805f9b34fb';
const _pyxisService = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
const _pyxisStatus = '49535343-1e4d-4bd9-ba61-23c647249616';
const _pyxisCommand = '49535343-8841-43f4-a8d4-ecbe34729bb3';

const _gramsBody = [0xDF, 0x06, 0x00, 0x00, 0x01, 0x00];
const _ouncesBody = [0xF6, 0x04, 0x00, 0x00, 0x03, 0x00];
const _sdkExampleBody = [0xD2, 0x04, 0x00, 0x00, 0x01, 0x00];

List<int> _frame(int command, List<int> payload) {
  final body = [payload.length + 1, ...payload];
  var even = 0;
  var odd = 0;
  for (var i = 0; i < body.length; i++) {
    if (i.isEven) {
      even = (even + body[i]) & 0xFF;
    } else {
      odd = (odd + body[i]) & 0xFF;
    }
  }
  return [0xEF, 0xDD, command, ...body, even, odd];
}

List<int> _weightFrame(List<int> body) => _frame(0x0C, [5, ...body]);
List<int> _statusFrame(int unit) => _frame(0x08, [0x5D, unit, 0x02]);

Future<void> _expectBatteryLevel(Scale scale, int expected) async {
  final info = scale as DeviceInformationCapable;
  if (info.currentDeviceInformation?.batteryLevel == expected) return;
  await info.deviceInformation
      .firstWhere((information) => information?.batteryLevel == expected)
      .timeout(const Duration(seconds: 2));
}

PluginManifest _manifest() => PluginManifest.fromJson(
  jsonDecode(File('$_pluginDir/manifest.json').readAsStringSync()),
);

Future<void> _loadPlugin(PluginManager manager) => manager.loadPlugin(
  id: _manifest().id,
  manifest: _manifest(),
  settings: {},
  jsCode: File('$_pluginDir/plugin.js').readAsStringSync(),
);

class _AcaiaTransport extends PluginBleFixtureTransport {
  _AcaiaTransport({
    required this.service,
    required this.notify,
    this.unit = 2,
    this.unitWeightBody = _gramsBody,
  }) : super('AA:BB:CC:DD:EE:FF', services: [service]);

  final String service;
  final String notify;
  final int unit;
  final List<int> unitWeightBody;
  bool _initWeightSent = false;

  @override
  Future<void> subscribe(
    String service,
    String characteristic,
    void Function(Uint8List) callback,
  ) async {
    operations.add('subscribe:$service:$characteristic');
    subscribers[characteristic] = callback;
  }

  @override
  Future<void> write(
    String serviceUUID,
    String characteristicUUID,
    Uint8List data, {
    bool withResponse = true,
    Duration? timeout,
  }) async {
    await super.write(
      serviceUUID,
      characteristicUUID,
      data,
      withResponse: withResponse,
      timeout: timeout,
    );
    if (!_initWeightSent && data[2] == 0x0C) {
      _initWeightSent = true;
      scheduleMicrotask(
        () => emit([..._statusFrame(unit), ..._weightFrame(unitWeightBody)]),
      );
    }
    if (data[2] == 0x06) {
      scheduleMicrotask(
        () => emit([..._statusFrame(unit), ..._weightFrame(unitWeightBody)]),
      );
    }
  }

  void emit(List<int> bytes) => subscribers[notify]!(Uint8List.fromList(bytes));
}

Future<(Scale, ScaleController, _AcaiaTransport)> _connect(
  PluginManager manager, {
  required String service,
  required String notify,
  int unit = 2,
  List<int> unitWeightBody = _gramsBody,
  String name = 'LUNAR-TEST',
  void Function(ScaleController)? beforeConnect,
}) async {
  final controller = ScaleController();
  final evidence = BleAdvertisementEvidence(
    name: name,
    serviceUuids: [service],
    servicesComplete: true,
  );
  final transport = _AcaiaTransport(
    service: service,
    notify: notify,
    unit: unit,
    unitWeightBody: unitWeightBody,
  );
  final scale = await manager.bleService.createCandidate(
    driver: manager.bleService.registry.decide(evidence).drivers.single,
    physicalId: transport.physicalId,
    evidence: evidence,
    admit: () => true,
    createTransport: () => transport,
  ) as Scale;
  beforeConnect?.call(controller);
  await controller.connectToScale(scale);
  return (scale, controller, transport);
}

void main() {
  test('the matcher claims Acaia names the plugin can drive, with or without a service', () async {
    final manager = PluginManager(kvStore: FakeKeyValueStoreService());
    addTearDown(manager.dispose);
    await _loadPlugin(manager);
    PluginBleOwnership decide(String name, List<String> services) => manager
        .bleService
        .registry
        .decide(
          BleAdvertisementEvidence(
            name: name,
            serviceUuids: services,
            servicesComplete: true,
          ),
        )
        .kind;

    for (final services in [
      const <String>[],
      const ['1820'],
      const [_pyxisService],
    ]) {
      for (final name in [
        'ACAIAL1E4B3',
        'ACAIAP-TEST',
        'LUNAR-TEST',
        'PEARLS532E71',
        'PROCHBT-TEST',
        'PYXIS-TEST',
        'CINCO-TEST',
        'INFOS-TEST',
        'acaial1e4b3',
      ]) {
        expect(
          decide(name, services),
          PluginBleOwnership.plugin,
          reason: '$name $services',
        );
      }
      for (final name in [
        'ANY',
        'MY LUNAR',
        'ACAIAS-P1234',
        'ACAIAS1234',
        'UMBRA1234',
        'COSMO1234',
        'ACAIAM-O1234',
      ]) {
        expect(
          decide(name, services),
          isNot(PluginBleOwnership.plugin),
          reason: '$name $services is not matched',
        );
      }
    }
  });

  test('an IPS scale connects, publishes grams and converts ounces', () async {
    final manager = PluginManager(kvStore: FakeKeyValueStoreService());
    await _loadPlugin(manager);
    final (scale, controller, transport) = await _connect(
      manager,
      service: _ipsService,
      notify: _ipsCharacteristic,
    );
    addTearDown(() async {
      controller.dispose();
      await manager.dispose();
    });

    expect(await scale.connectionState.first, ConnectionState.connected);
    expect(
      transport.writes.every(
        (write) =>
            write.characteristicUUID == _ipsCharacteristic &&
            !write.withResponse,
      ),
      isTrue,
    );

    final grams = controller.weightSnapshot.first;
    transport.emit(_weightFrame(_gramsBody));
    expect((await grams).weight, closeTo(175.9, 0.001));

    final ounces = controller.weightSnapshot.first;
    transport.emit([..._statusFrame(5), ..._weightFrame(_ouncesBody)]);
    expect((await ounces).weight, closeTo(36.0039, 0.001));

    transport.writes.clear();
    await scale.tare();
    expect(
      transport.writes.where((write) => write.data[2] == 0x04),
      hasLength(3),
    );
    await scale.disconnect();
  });

  for (final (label, unit, body, expected) in [
    ('unit code 0 in grams', 0, _gramsBody, 175.9),
    ('unit code 1 in ounces', 1, _ouncesBody, 36.0039),
    ('unit code 5 in ounces', 5, _ouncesBody, 36.0039),
  ]) {
    test(
      'a scale reporting $label publishes only grams from start-up',
      () async {
        final manager = PluginManager(kvStore: FakeKeyValueStoreService());
        await _loadPlugin(manager);
        final weights = <double>[];
        StreamSubscription<WeightSnapshot>? subscription;
        final (scale, controller, transport) = await _connect(
          manager,
          service: _ipsService,
          notify: _ipsCharacteristic,
          unit: unit,
          unitWeightBody: body,
          beforeConnect: (controller) => subscription = controller
              .weightSnapshot
              .listen((snapshot) => weights.add(snapshot.weight)),
        );
        addTearDown(() async {
          await subscription?.cancel();
          controller.dispose();
          await manager.dispose();
        });

        expect(await scale.connectionState.first, ConnectionState.connected);
        final next = controller.weightSnapshot.first;
        transport.emit([..._statusFrame(unit), ..._weightFrame(body)]);
        await next;
        expect(weights, isNotEmpty);
        for (final weight in weights) {
          expect(weight, closeTo(expected, 0.001));
        }
        await scale.disconnect();
      },
    );
  }

  test('the battery level from a status message reaches scale info', () async {
    final manager = PluginManager(kvStore: FakeKeyValueStoreService());
    await _loadPlugin(manager);
    final (scale, controller, transport) = await _connect(
      manager,
      service: _ipsService,
      notify: _ipsCharacteristic,
    );
    addTearDown(() async {
      controller.dispose();
      await manager.dispose();
    });

    expect(await scale.connectionState.first, ConnectionState.connected);
    await _expectBatteryLevel(scale, 93);

    final next = controller.weightSnapshot.first;
    transport.emit([..._frame(0x08, [60, 2, 2]), ..._weightFrame(_gramsBody)]);
    expect((await next).weight, closeTo(175.9, 0.001));
    await _expectBatteryLevel(scale, 60);
    await scale.disconnect();
  });

  test('a Pyxis takes decimal places from the status unit', () async {
    final manager = PluginManager(kvStore: FakeKeyValueStoreService());
    await _loadPlugin(manager);
    final (scale, controller, transport) = await _connect(
      manager,
      service: _pyxisService,
      notify: _pyxisStatus,
      name: 'PYXIS-TEST',
    );
    addTearDown(() async {
      controller.dispose();
      await manager.dispose();
    });

    expect(await scale.connectionState.first, ConnectionState.connected);
    final grams = controller.weightSnapshot.first;
    transport.emit([..._statusFrame(2), ..._weightFrame(_sdkExampleBody)]);
    expect((await grams).weight, closeTo(12.34, 0.001));

    final ounces = controller.weightSnapshot.first;
    transport.emit([..._statusFrame(5), ..._weightFrame(_sdkExampleBody)]);
    expect((await ounces).weight, closeTo(0.1234 * 28.349523125, 0.001));
    await scale.disconnect();
  });

  test('a Pyxis scale writes commands with acknowledgement', () async {
    final manager = PluginManager(kvStore: FakeKeyValueStoreService());
    await _loadPlugin(manager);
    final (scale, controller, transport) = await _connect(
      manager,
      service: _pyxisService,
      notify: _pyxisStatus,
    );
    addTearDown(() async {
      controller.dispose();
      await manager.dispose();
    });

    expect(await scale.connectionState.first, ConnectionState.connected);
    expect(
      transport.writes.every(
        (write) =>
            write.characteristicUUID == _pyxisCommand && write.withResponse,
      ),
      isTrue,
    );
    await scale.disconnect();
  });
}
