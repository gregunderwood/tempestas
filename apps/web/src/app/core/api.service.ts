import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { buildRequestContext, type RequestOptions } from './background-request';
import type {
  AddMachinePayload,
  AddedMachine,
  AdmitNodePayload,
  AppliedRuleTemplate,
  ApplyRuleTemplatePayload,
  MachineKindOffer,
  CalibrationChange,
  CalibrationProposal,
  CalibrationProposalRequest,
  ConfirmCalibrationsRequest,
  Co2EnrichmentQuery,
  Co2EnrichmentReport,
  CreateDevicePayload,
  CreateZonePayload,
  DayNightStats,
  Device,
  EquipmentRuntimeQuery,
  EquipmentRuntimeReport,
  FreezeMarginQuery,
  FreezeMarginReport,
  MetricKey,
  Node,
  NodeConfigurationRequest,
  NodeConfigurationSend,
  NodeHealthQuery,
  NodeHealthReport,
  NodeRebootRequest,
  NodeUpdateRequest,
  NewZoneDefaults,
  Reading,
  ReadingStats,
  ReadingsQuery,
  RuleTemplate,
  RulesEvaluation,
  RulesCycle,
  SensorCalibration,
  SetCalibrationRequest,
  SyncNowAccepted,
  TimeInRangeQuery,
  TimeInRangeReport,
  UpdateDevicePayload,
  UpdateNodePayload,
  UpgradeAccepted,
  UpgradeRequest,
  WaitingMachine,
  Zone,
  ZoneHistoryReport,
  ZoneRuleChange,
} from '@tempestas/domain';

const API_ROOT = '/api';

type QueryParameters =
  | ReadingsQuery
  | EquipmentRuntimeQuery
  | FreezeMarginQuery
  | NodeHealthQuery
  | TimeInRangeQuery
  | Co2EnrichmentQuery;

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  fetchNodes(options: RequestOptions = {}): Observable<Node[]> {
    return this.getFromApi<Node[]>('/nodes', options);
  }

  admitNode(id: string, payload: AdmitNodePayload = {}): Observable<Node> {
    return this.postToApi<Node>(`/nodes/${id}/admit`, payload);
  }

  disableNode(id: string): Observable<Node> {
    return this.postToApi<Node>(`/nodes/${id}/disable`);
  }

  updateNode(id: string, request: NodeUpdateRequest): Observable<Node> {
    return this.postToApi<Node>(`/nodes/${id}/update`, request);
  }

  rollBackNode(id: string, request: NodeUpdateRequest): Observable<Node> {
    return this.postToApi<Node>(`/nodes/${id}/roll-back`, request);
  }

  rebootNode(id: string, shown: NodeRebootRequest): Observable<Node> {
    return this.postToApi<Node>(`/nodes/${id}/reboot`, shown);
  }

  editNode(id: string, payload: UpdateNodePayload): Observable<Node> {
    return this.http.put<Node>(`${API_ROOT}/nodes/${id}`, payload);
  }

  sendNodeConfiguration(
    id: string,
    confirmed: NodeConfigurationRequest,
  ): Observable<Node> {
    return this.postToApi<Node>(`/nodes/${id}/configuration`, confirmed);
  }

  fetchNodeConfigurations(id: string): Observable<NodeConfigurationSend[]> {
    return this.getFromApi<NodeConfigurationSend[]>(
      `/nodes/${id}/configurations`,
    );
  }

  fetchWaitingMachines(
    options: RequestOptions = {},
  ): Observable<WaitingMachine[]> {
    return this.getFromApi<WaitingMachine[]>('/machines', options);
  }

  fetchMachineKinds(
    options: RequestOptions = {},
  ): Observable<MachineKindOffer[]> {
    return this.getFromApi<MachineKindOffer[]>('/machines/kinds', options);
  }

  addHardware(machine: AddMachinePayload): Observable<AddedMachine> {
    return this.postToApi<AddedMachine>('/machines', machine);
  }

  cancelMachine(id: string): Observable<void> {
    return this.http.delete<void>(`${API_ROOT}/machines/${id}`);
  }

  fetchDevices(options: RequestOptions = {}): Observable<Device[]> {
    return this.getFromApi<Device[]>('/devices', options);
  }

  createDevice(payload: CreateDevicePayload): Observable<Device> {
    return this.postToApi<Device>('/devices', payload);
  }

  updateDevice(id: string, payload: UpdateDevicePayload): Observable<Device> {
    return this.http.put<Device>(`${API_ROOT}/devices/${id}`, payload);
  }

  turnOn(id: string): Observable<Device> {
    return this.postToApi<Device>(`/devices/${id}/on`);
  }

  turnOff(id: string): Observable<Device> {
    return this.postToApi<Device>(`/devices/${id}/off`);
  }

  // Bypasses the cooldown, not the already-on check, so it is never a plain toggle.
  forceOn(id: string): Observable<Device> {
    return this.postToApi<Device>(`/devices/${id}/force-on`);
  }

  setRulesEnabled(id: string, rulesEnabled: boolean): Observable<Device> {
    return this.http.patch<Device>(`${API_ROOT}/devices/${id}`, {
      rulesEnabled,
    });
  }

  fetchLatestReadings(options: RequestOptions = {}): Observable<Reading[]> {
    return this.getFromApi<Reading[]>('/readings/latest', options);
  }

  fetchReadings(
    query: ReadingsQuery = {},
    options: RequestOptions = {},
  ): Observable<Reading[]> {
    return this.getFromApi<Reading[]>('/readings', options, query);
  }

  fetchStats(query: ReadingsQuery = {}): Observable<ReadingStats> {
    return this.getFromApi<ReadingStats>('/readings/stats', {}, query);
  }

  fetchDayNightStats(
    query: ReadingsQuery = {},
    options: RequestOptions = {},
  ): Observable<DayNightStats> {
    return this.getFromApi<DayNightStats>(
      '/readings/stats/day-night',
      options,
      query,
    );
  }

  fetchEquipmentRuntime(
    query: EquipmentRuntimeQuery = {},
    options: RequestOptions = {},
  ): Observable<EquipmentRuntimeReport> {
    return this.getFromApi<EquipmentRuntimeReport>(
      '/reports/equipment-runtime',
      options,
      query,
    );
  }

  fetchFreezeMargin(
    query: FreezeMarginQuery = {},
    options: RequestOptions = {},
  ): Observable<FreezeMarginReport> {
    return this.getFromApi<FreezeMarginReport>(
      '/reports/freeze-margin',
      options,
      query,
    );
  }

  fetchNodeHealth(
    query: NodeHealthQuery = {},
    options: RequestOptions = {},
  ): Observable<NodeHealthReport> {
    return this.getFromApi<NodeHealthReport>(
      '/reports/node-health',
      options,
      query,
    );
  }

  fetchTimeInRange(
    query: TimeInRangeQuery = {},
    options: RequestOptions = {},
  ): Observable<TimeInRangeReport> {
    return this.getFromApi<TimeInRangeReport>(
      '/reports/time-in-range',
      options,
      query,
    );
  }

  fetchCo2Enrichment(
    query: Co2EnrichmentQuery = {},
    options: RequestOptions = {},
  ): Observable<Co2EnrichmentReport> {
    return this.getFromApi<Co2EnrichmentReport>(
      '/reports/co2-enrichment',
      options,
      query,
    );
  }

  fetchZones(options: RequestOptions = {}): Observable<Zone[]> {
    return this.getFromApi<Zone[]>('/zones', options);
  }

  fetchNewZoneDefaults(): Observable<NewZoneDefaults> {
    return this.getFromApi<NewZoneDefaults>('/zones/defaults');
  }

  createZone(payload: CreateZonePayload): Observable<Zone> {
    return this.postToApi<Zone>('/zones', payload);
  }

  fetchRuleTemplates(): Observable<RuleTemplate[]> {
    return this.getFromApi<RuleTemplate[]>('/zones/templates');
  }

  applyRuleTemplate(
    zoneId: string,
    payload: ApplyRuleTemplatePayload,
  ): Observable<AppliedRuleTemplate> {
    return this.postToApi<AppliedRuleTemplate>(
      `/zones/${encodeURIComponent(zoneId)}/template`,
      payload,
    );
  }

  fetchZoneRuleChanges(
    zoneId: string,
    options: RequestOptions = {},
  ): Observable<ZoneRuleChange[]> {
    return this.getFromApi<ZoneRuleChange[]>(
      `/zones/${encodeURIComponent(zoneId)}/rule-changes`,
      options,
    );
  }

  fetchZoneHistory(
    options: RequestOptions = {},
  ): Observable<ZoneHistoryReport> {
    return this.getFromApi<ZoneHistoryReport>('/zone-history', options);
  }

  fetchLatestRulesCycle(
    options: RequestOptions = {},
  ): Observable<RulesCycle | null> {
    return this.getFromApi<{ cycle: RulesCycle | null }>(
      '/rules/latest-cycle',
      options,
    ).pipe(map((body) => body.cycle));
  }

  fetchCalibrations(
    options: RequestOptions = {},
  ): Observable<SensorCalibration[]> {
    return this.getFromApi<SensorCalibration[]>('/calibrations', options);
  }

  fetchCalibrationChanges(
    options: RequestOptions = {},
  ): Observable<CalibrationChange[]> {
    return this.getFromApi<CalibrationChange[]>(
      '/calibrations/changes',
      options,
    );
  }

  proposeCalibrations(
    request: CalibrationProposalRequest,
  ): Observable<CalibrationProposal> {
    return this.postToApi<CalibrationProposal>(
      '/calibrations/proposals',
      request,
    );
  }

  confirmCalibrations(
    request: ConfirmCalibrationsRequest,
  ): Observable<SensorCalibration[]> {
    return this.http.put<SensorCalibration[]>(
      `${API_ROOT}/calibrations`,
      request,
    );
  }

  setCalibration(
    nodeUuid: string,
    sensorId: string,
    metric: MetricKey,
    request: SetCalibrationRequest,
  ): Observable<SensorCalibration> {
    return this.http.put<SensorCalibration>(
      `${API_ROOT}${buildCalibrationPath(nodeUuid, sensorId, metric)}`,
      request,
    );
  }

  clearCalibration(
    nodeUuid: string,
    sensorId: string,
    metric: MetricKey,
  ): Observable<void> {
    return this.http.delete<void>(
      `${API_ROOT}${buildCalibrationPath(nodeUuid, sensorId, metric)}`,
    );
  }

  fetchLastEvaluation(): Observable<RulesEvaluation[]> {
    return this.getFromApi<RulesEvaluation[]>('/rules/last-evaluation');
  }

  requestUpgrade(request: UpgradeRequest): Observable<UpgradeAccepted> {
    return this.postToApi<UpgradeAccepted>('/system/upgrade', request);
  }

  requestSyncNow(): Observable<SyncNowAccepted> {
    return this.postToApi<SyncNowAccepted>('/system/sync-now');
  }

  private getFromApi<Payload>(
    path: string,
    options: RequestOptions = {},
    query?: QueryParameters,
  ): Observable<Payload> {
    return this.http.get<Payload>(`${API_ROOT}${path}`, {
      params: query === undefined ? undefined : buildQueryParams(query),
      context: buildRequestContext(options),
    });
  }

  private postToApi<Payload>(
    path: string,
    body: object = {},
  ): Observable<Payload> {
    return this.http.post<Payload>(`${API_ROOT}${path}`, body);
  }
}

function buildCalibrationPath(
  nodeUuid: string,
  sensorId: string,
  metric: MetricKey,
): string {
  return `/nodes/${nodeUuid}/calibrations/${encodeURIComponent(sensorId)}/${metric}`;
}

// Undefined keys are dropped rather than sent as the string "undefined".
function buildQueryParams(query: QueryParameters): HttpParams {
  let params = new HttpParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      params = params.set(key, String(value));
    }
  }
  return params;
}
