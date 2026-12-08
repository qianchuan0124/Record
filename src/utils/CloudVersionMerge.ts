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
    v2.forEach((item, index) => {
        if (!used.has(index)) {
            result.push(item);
        }
    });
    return result;
}
