export interface V2DeviceTagLike {
    device_tag?: string | null;
}

/** v2 快照的设备标识来自 device_tag，不是云 .db 的 tag。 */
export function v2DeviceKey(item: V2DeviceTagLike): string {
    return String(item.device_tag || "");
}

export interface CloudVersionLike {
    key: string;
    kind: string;
    created_ts: number;
    device_label: string;
    deviceKey?: string;
    isMine?: boolean;
    snapshot: string;
    v2Snapshot?: string;
    has_conflicts?: boolean;
    conflict_count?: number;
    [key: string]: any;
}

/**
 * 把旧 .db 云快照与同一设备的 v2 快照合并成一行。
 * 设备名可能重复（例如两台 Mac），时间也可能接近；只有候选唯一时才绑定，
 * 否则保留两行，避免把错误的 v2 文件挂到快照上。
 */
export function mergeCloudV2Versions<T extends CloudVersionLike>(cloud: T[], v2: T[]): T[] {
    const used = new Set<number>();
    const result: T[] = [];
    for (const cloudRow of cloud) {
        const sameDevice = (item: T) => {
            if (!cloudRow.deviceKey && !item.deviceKey) {
                // 旧快照没有唯一设备标识，无法安全判断归属，宁可保留两行。
                return false;
            }
            return !!cloudRow.deviceKey && !!item.deviceKey && cloudRow.deviceKey === item.deviceKey;
        };
        const candidates = v2
            .map((item, index) => ({ item, index }))
            .filter(({ item, index }) =>
                !used.has(index) &&
                item.kind === "v2" &&
                Math.abs(cloudRow.created_ts - item.created_ts) <= 5 &&
                sameDevice(item)
            );
        const backups = candidates.filter(({ item }) => /^\.?record-backup-/.test(item.snapshot));
        const selected = backups.length === 1 ? backups[0] : candidates.length === 1 ? candidates[0] : null;
        if (!selected) {
            result.push(cloudRow);
            continue;
        }
        const { item: v2Item } = selected;
        // 同一设备的 state 与 backup 同秒出现时，选中 backup 后把同组候选一起隐藏，避免重复行。
        for (const candidate of candidates) {
            used.add(candidate.index);
        }
        result.push({
            ...cloudRow,
            v2Snapshot: v2Item.snapshot,
            has_conflicts: v2Item.has_conflicts,
            conflict_count: v2Item.conflict_count,
        });
    }
    // 没有云 .db 可配对的 v2 行（例如移动端备份）也需要把同设备的
    // state + backup 合成一行，否则版本列表会出现两份相同数据。
    // 两个文件落盘可能相差一两秒，按 5 秒窗口归组，而不是要求 created_ts 完全相同。
    const UNPAIRED_V2_WINDOW_SEC = 5;
    const remaining = v2
        .map((item, index) => ({ item, index }))
        .filter(({ index }) => !used.has(index));
    const byDevice = new Map<string, Array<{ item: T; index: number }>>();
    for (const row of remaining) {
        if (!row.item.deviceKey) {
            result.push(row.item);
            continue;
        }
        const rows = byDevice.get(row.item.deviceKey);
        if (rows) {
            rows.push(row);
        } else {
            byDevice.set(row.item.deviceKey, [row]);
        }
    }
    const appendGroup = (group: Array<{ item: T; index: number }>) => {
        if (group.length === 0) {
            return;
        }
        const backups = group.filter(({ item }) => /^\.?record-backup-/.test(item.snapshot));
        if (backups.length === 1) {
            result.push(backups[0].item);
            return;
        }
        if (group.length === 1) {
            result.push(group[0].item);
            return;
        }
        for (const row of group) {
            result.push(row.item);
        }
    };
    for (const rows of byDevice.values()) {
        rows.sort((left, right) => left.item.created_ts - right.item.created_ts || left.index - right.index);
        let group: Array<{ item: T; index: number }> = [];
        for (const row of rows) {
            if (group.length === 0 || row.item.created_ts - group[0].item.created_ts <= UNPAIRED_V2_WINDOW_SEC) {
                group.push(row);
            } else {
                appendGroup(group);
                group = [row];
            }
        }
        appendGroup(group);
    }
    return result;
}
