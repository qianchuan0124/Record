import { IpcType } from "@/models/IpcResponse";
import L10n from "@/configs/L10n.json";

export interface DataCounts {
  record: number;
  salary: number;
  bonus: number;
  budget: number;
  deposit: number;
  category: number;
}

export interface CloudSnapshot {
  snapshot: string;
  tag: string;
  mode: "manual" | "auto";
  counts: DataCounts | null;
  created_at: string;
  created_ts: number;
  device_label: string;
  is_mine: boolean;
  is_latest: boolean;
  downloaded: boolean;
  size: number;
  record_count: number;
  has_category: boolean;
  app_version: string;
  sha256: string;
}

export interface CloudSyncManifest {
  snapshot: string;
  created_at: string;
  created_ts: number;
  device: string;
  app_version: string;
  sha256: string;
  size: number;
  counts: Partial<DataCounts> & { record: number };
  custom_category: boolean;
}

export interface MobileBackupItem {
  file: string;
  name: string;
  created_at: string;
  created_ts: number;
  device: string;
  counts: DataCounts;
  size: number;
}


export interface V2SnapshotItem {
  snapshot: string;
  device_id: string;
  device_tag: string;
  device_label: string;
  platform: string;
  created_at: string;
  created_ts: number;
  record_count: number;
  counts: DataCounts;
  category_count: number;
  tombstone_count: number;
  size: number;
  is_mine: boolean;
  has_conflicts?: boolean;
  conflict_count?: number;
}

export interface SyncConflict {
  id: string;
  entityType: string;
  syncID: string;
  field: string;
  label: string;
  local: string | number | boolean;
  remote: string | number | boolean;
  localPlatform: string;
  remotePlatform: string;
  entityTitle: string;
  entityMeta: string;
  entityLocal?: any;
  entityRemote?: any;
}

export interface SyncMergeReport {
  sourceDevice: string;
  sourcePlatform: string;
  insertedRecords: number;
  insertedRemoteRecordIDs?: string[];
  updatedRecords: number;
  deletedRecords: number;
  insertedCategories: number;
  updatedCategories: number;
  insertedBanks: number;
  updatedBanks: number;
  insertedDeposits: number;
  updatedDeposits: number;
  insertedPayroll: number;
  updatedPayroll: number;
  insertedBudgets: number;
  updatedBudgets: number;
  conflicts: SyncConflict[];
}

export type DuplicateEntity = "record" | "bank" | "deposit" | "salary" | "bonus" | "budget";

export interface SalaryDuplicateGroup {
  entity: DuplicateEntity;
  ids: number[];
  syncUuids: string[];
  remoteIds?: number[];
  count: number;
  title: string;
  subtitle: string;
  key: string;
}

export interface SalaryDuplicateReview {
  groups: SalaryDuplicateGroup[];
  duplicateCount: number;
}

export interface V2MergeResult {
  report: SyncMergeReport;
  local_backup: string;
  salary_review?: SalaryDuplicateReview;
}

export interface CloudSyncStatus {
  platform: string;
  autoBackup: boolean;
  autoSync: boolean;
  autoMerge: boolean;
  counts: DataCounts;
  folder: string;
  detected: boolean;
  available: boolean;
  lastTime: string;
  lastSnapshot: string;
  dirty: boolean;
  record_count: number;
  local_size: number;
  latest: CloudSyncManifest | null;
  latest_downloaded: boolean;
  snapshot_count: number;
}

export interface CloudBackupResult {
  skipped: boolean;
  folder: string;
  snapshot: string;
  created_at: string;
  record_count: number;
  device: string;
}

export interface CloudRestoreResult {
  snapshot: string;
  record_count: number;
  local_backup: string;
  category_restored: boolean;
  created_at: string;
}

async function invoke<T>(channel: string, ...args: any[]): Promise<T> {
  const response = await window.electron.ipcRenderer.invoke(channel, ...args);
  if (!response || response.ok !== true) {
    throw new Error((response && response.error) || L10n.unknown_error);
  }
  return response.data as T;
}

export function fetchV2Snapshots(includeConflicts = true): Promise<V2SnapshotItem[]> {
  return invoke<V2SnapshotItem[]>(IpcType.CLOUD_SYNC_V2_SNAPSHOTS, includeConflicts);
}

export function previewV2Snapshot(snapshot: string): Promise<{ report: SyncMergeReport }> {
  return invoke<{ report: SyncMergeReport }>(IpcType.CLOUD_SYNC_PREVIEW_V2, snapshot);
}

export function mergeV2Snapshot(
  snapshot: string,
  conflicts: SyncConflict[] = [],
  choices: { [key: string]: boolean } = {}
): Promise<V2MergeResult> {
  return invoke<V2MergeResult>(
    IpcType.CLOUD_SYNC_MERGE_V2,
    snapshot,
    JSON.parse(JSON.stringify(conflicts)),
    JSON.parse(JSON.stringify(choices))
  );
}

export function overwriteV2Snapshot(snapshot: string): Promise<V2MergeResult> {
  return invoke<V2MergeResult>(IpcType.CLOUD_SYNC_OVERWRITE_V2, snapshot);
}

export function backupLocalBeforeImport(): Promise<string> {
  return invoke<string>(IpcType.CLOUD_SYNC_LOCAL_BACKUP);
}

export function restoreLocalImportBackup(folder: string): Promise<{ sidecarsSkipped: string[] }> {
  return invoke<{ sidecarsSkipped: string[] }>(IpcType.CLOUD_SYNC_RESTORE_IMPORT_BACKUP, folder);
}

export function pendingLocalImportBackup(): Promise<string> {
  return invoke<string>(IpcType.CLOUD_SYNC_PENDING_IMPORT_BACKUP);
}

export function finishLocalImportBackup(folder: string): Promise<boolean> {
  return invoke<boolean>(IpcType.CLOUD_SYNC_FINISH_IMPORT_BACKUP, folder);
}

export function fetchSalaryReview(): Promise<SalaryDuplicateReview> {
  return invoke<SalaryDuplicateReview>(IpcType.CLOUD_SYNC_SALARY_REVIEW);
}

export type DuplicateAction = "keep" | "merge" | "remove";

export function resolveSalaryReview(
  groups: SalaryDuplicateGroup[],
  action: DuplicateAction | Record<string, DuplicateAction>
): Promise<{ changed: number; reviewedIDs: string[] }> {
  return invoke<{ changed: number; reviewedIDs: string[] }>(
    IpcType.CLOUD_SYNC_RESOLVE_SALARY_REVIEW,
    JSON.parse(JSON.stringify(groups)),
    action
  );
}

export function resolveV2Conflicts(conflicts: SyncConflict[], choices: { [key: string]: boolean }): Promise<number> {
  // Vue reactive proxy 无法直接 structured clone，先转成普通对象再 IPC。
  return invoke<number>(
    IpcType.CLOUD_SYNC_RESOLVE_V2,
    JSON.parse(JSON.stringify(conflicts)),
    JSON.parse(JSON.stringify(choices))
  );
}

export function fetchCloudSyncStatus(): Promise<CloudSyncStatus> {
  return invoke<CloudSyncStatus>(IpcType.CLOUD_SYNC_STATUS);
}

export function updateCloudSyncSettings(patch: { autoBackup: boolean; autoSync: boolean }): Promise<CloudSyncStatus> {
  return invoke<CloudSyncStatus>(IpcType.CLOUD_SYNC_SETTINGS, patch);
}

export function backupToCloud(force = false): Promise<CloudBackupResult> {
  return invoke<CloudBackupResult>(IpcType.CLOUD_SYNC_BACKUP, force);
}

export function fetchCloudSnapshots(): Promise<CloudSnapshot[]> {
  return invoke<CloudSnapshot[]>(IpcType.CLOUD_SYNC_SNAPSHOTS);
}

export function fetchMobileBackups(): Promise<MobileBackupItem[]> {
  return invoke<MobileBackupItem[]>(IpcType.CLOUD_SYNC_MOBILE_BACKUPS);
}

export function importMobileBackup(file: string): Promise<any> {
  return invoke<any>(IpcType.CLOUD_SYNC_IMPORT_MOBILE, file);
}

export function restoreCloudSnapshot(snapshot: string): Promise<CloudRestoreResult> {
  return invoke<CloudRestoreResult>(IpcType.CLOUD_SYNC_RESTORE, snapshot);
}

export function chooseCloudSyncDir(): Promise<CloudSyncStatus> {
  return invoke<CloudSyncStatus>(IpcType.CLOUD_SYNC_CHOOSE_DIR);
}

export function openCloudSyncDir(): Promise<boolean> {
  return invoke<boolean>(IpcType.CLOUD_SYNC_OPEN_DIR);
}

export function formatSize(bytes: number): string {
  if (!bytes) {
    return "-";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
