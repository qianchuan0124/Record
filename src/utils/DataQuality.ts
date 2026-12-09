import crypto from "crypto";
import { getDb, stampMissingSyncIdentity } from "@/db/Database";
import { logInfo } from "./Log";
import { cleanInvalidCategoryData, readPersistedTombstones, writePersistedTombstones } from "./SyncV2";

const INVALID_TEXT_PATTERN = /[\uFFFD\uFFFE\uFFFF]/;

interface InvalidRecordRow {
    id: number;
    syncUuid: string;
    category: string;
    subCategory: string;
    remark: string;
}

function hasInvalidText(row: InvalidRecordRow): boolean {
    return [row.category, row.subCategory, row.remark].some((value) => INVALID_TEXT_PATTERN.test(String(value || "")));
}

async function markDeleted(table: "record", ids: number[], now: number): Promise<void> {
    if (ids.length === 0) {
        return;
    }
    const placeholders = ids.map(() => "?").join(", ");
    const db = getDb();
    await new Promise<void>((resolve, reject) => {
        db.run(
            `UPDATE ${table} SET isDeleted = 1, deletedAt = ?, updatedAt = ? WHERE id IN (${placeholders})`,
            [now, now, ...ids],
            (error: Error | null) => {
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            }
        );
    });
}

/**
 * 同步后清理端上的乱码记录：只标记删除并保留 syncUuid，让下一次 v2 导出携带删除墓碑。
 * 不物理删除，避免旧客户端继续按原 ID 把数据带回来。
 */
export async function cleanInvalidRecords(): Promise<{ removed: number; ids: string[] }> {
    await stampMissingSyncIdentity();
    const db = getDb();
    const rows = await new Promise<InvalidRecordRow[]>((resolve, reject) => {
        db.all(
            "SELECT id, syncUuid, category, subCategory, remark FROM record WHERE COALESCE(isDeleted, 0) = 0",
            [],
            (error: Error | null, data: InvalidRecordRow[]) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(data || []);
                }
            }
        );
    });
    const invalid = rows.filter(hasInvalidText);
    if (invalid.length === 0) {
        return { removed: 0, ids: [] };
    }

    await markDeleted("record", invalid.map((row) => row.id), Date.now());
    const syncIds = invalid.map((row) => String(row.syncUuid || "")).filter(Boolean);
    logInfo(`invalid records marked deleted: ${syncIds.join(", ")}`);
    return { removed: invalid.length, ids: syncIds };
}

/** 同步前后及启动时统一清理乱码记录/分类；薪资和业务数据只按 syncUuid 识别。 */
export async function cleanSyncedData(): Promise<void> {
    await cleanInvalidRecords();
    try {
        cleanInvalidCategoryData();
    } catch (error) {
        // 分类清理是辅助修复，失败不能阻断同步/启动主流程。
        logInfo("clean invalid categories failed: " + error);
    }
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

interface DuplicateRow {
    id: number;
    syncUuid?: string;
    updatedAt?: number;
    originPlatform?: string;
    [key: string]: any;
}

interface DuplicateConfig {
    table: string;
    query: string;
    key: (row: DuplicateRow) => string;
    title: (row: DuplicateRow) => string;
    subtitle: (row: DuplicateRow) => string;
}

function cents(value: any): number {
    return Math.round((Number(value) || 0) * 100);
}

function dayKey(value: any): string {
    const date = new Date(Number(value) || 0);
    if (isNaN(date.getTime())) {
        return "";
    }
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const DUPLICATE_CONFIGS: DuplicateConfig[] = [
    {
        table: "record",
        query: `SELECT id, syncUuid, updatedAt, date, amount, type, category, subCategory, remark, countInBudget
                FROM record WHERE COALESCE(isDeleted, 0) = 0`,
        key: (row) => [
            dayKey(row.date),
            String(cents(row.amount)),
            String(row.type || ""),
            String(row.category || ""),
            String(row.subCategory || ""),
            String(row.remark || ""),
            row.countInBudget === false || Number(row.countInBudget) === 0 ? "0" : "1",
        ].join("|"),
        title: (row) => `${row.type === "收入" ? "收入" : "支出"} ${(Number(row.amount) || 0).toFixed(2)}`,
        subtitle: (row) => [dayKey(row.date), row.category, row.subCategory, row.remark].filter(Boolean).join(" · "),
    },
    {
        table: "deposit_bank",
        query: `SELECT id, syncUuid, updatedAt, name FROM deposit_bank WHERE COALESCE(isDeleted, 0) = 0`,
        key: (row) => String(row.name || "").trim(),
        title: (row) => String(row.name || ""),
        subtitle: () => "银行",
    },
    {
        table: "deposit_record",
        query: `SELECT d.id, d.syncUuid, d.updatedAt, d.startDate, d.amount, d.years, d.rate, d.interest,
                       COALESCE(b.name, '') AS bankName
                FROM deposit_record d
                LEFT JOIN deposit_bank b ON b.id = CASE WHEN d.bankKey LIKE 'c:%' THEN CAST(substr(d.bankKey, 3) AS INTEGER) ELSE d.bankId END
                WHERE COALESCE(d.isDeleted, 0) = 0`,
        key: (row) => [
            String(row.bankName || ""),
            String(cents(row.amount)),
            dayKey(row.startDate),
            String(cents(row.years)),
            String(cents(row.rate)),
            String(cents(row.interest)),
        ].join("|"),
        title: (row) => `${row.bankName || "存款"} ${(Number(row.amount) || 0).toFixed(2)}`,
        subtitle: (row) => dayKey(row.startDate),
    },
    {
        table: "salary_record",
        query: `SELECT id, syncUuid, updatedAt, date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax
                FROM salary_record WHERE COALESCE(isDeleted, 0) = 0`,
        key: (row) => [
            dayKey(row.date),
            String(cents(row.baseSalary)),
            String(cents(row.overtimePay)),
            String(cents(row.oneTimeBonus)),
            String(cents(row.socialInsurance)),
        ].join("|"),
        title: (row) => dayKey(row.date),
        subtitle: (row) => `基本 ${(Number(row.baseSalary) || 0).toFixed(2)} · 实发 ${(
            (Number(row.baseSalary) || 0) + (Number(row.overtimePay) || 0) + (Number(row.oneTimeBonus) || 0) -
            (Number(row.socialInsurance) || 0) - (Number(row.tax) || 0)
        ).toFixed(2)}`,
    },
    {
        table: "annual_bonus",
        query: `SELECT id, syncUuid, updatedAt, date, bonus, tax, taxRate
                FROM annual_bonus WHERE COALESCE(isDeleted, 0) = 0`,
        key: (row) => [dayKey(row.date), String(cents(row.bonus)), String(cents(row.taxRate))].join("|"),
        title: (row) => dayKey(row.date),
        subtitle: (row) => `奖金 ${(Number(row.bonus) || 0).toFixed(2)}`,
    },
    {
        table: "budget_item",
        query: `SELECT id, syncUuid, updatedAt, name, amount FROM budget_item WHERE COALESCE(isDeleted, 0) = 0`,
        key: (row) => [String(row.name || "").trim(), String(cents(row.amount))].join("|"),
        title: (row) => String(row.name || ""),
        subtitle: (row) => (Number(row.amount) || 0).toFixed(2),
    },
];

async function queryRows(config: DuplicateConfig): Promise<DuplicateRow[]> {
    return new Promise<DuplicateRow[]>((resolve, reject) => {
        getDb().all(config.query, [], (error: Error | null, data: DuplicateRow[]) => {
            if (error) {
                reject(error);
            } else {
                resolve(data || []);
            }
        });
    });
}

function compareDuplicateRows(left: DuplicateRow, right: DuplicateRow): number {
    const byTime = Number(right.updatedAt || 0) - Number(left.updatedAt || 0);
    if (byTime !== 0) {
        return byTime;
    }
    // 不能使用本地自增 id 做 tie-break：两端 id 不同会选出不同记录。
    const leftID = String(left.syncUuid || "").toUpperCase();
    const rightID = String(right.syncUuid || "").toUpperCase();
    if (leftID !== rightID) {
        return leftID > rightID ? -1 : 1;
    }
    return Number(right.id) - Number(left.id);
}

/** 查找所有实体的同内容、不同 syncUuid 组；分类由名称唯一，不参与。 */
export async function findLegacySalaryDuplicates(remoteSyncIDs: string[] = []): Promise<SalaryDuplicateReview> {
    await stampMissingSyncIdentity();
    const remoteSet = new Set(remoteSyncIDs.map((id) => String(id || "").toUpperCase()).filter(Boolean));
    const groups: SalaryDuplicateGroup[] = [];
    for (const config of DUPLICATE_CONFIGS) {
        const rows = await queryRows(config);
        const buckets = new Map<string, DuplicateRow[]>();
        for (const row of rows) {
            const key = config.key(row);
            if (!key) {
                continue;
            }
            const bucket = buckets.get(key);
            if (bucket) {
                bucket.push(row);
            } else {
                buckets.set(key, [row]);
            }
        }
        for (const [key, bucket] of buckets) {
            if (bucket.length < 2) {
                continue;
            }
            // 只审核“同内容但不同 syncUuid”的组；同一 ID 的重复行交给身份迁移修复。
            const distinctSyncIDs = new Set(
                bucket.map((row) => String(row.syncUuid || "").toUpperCase()).filter(Boolean)
            );
            if (distinctSyncIDs.size < 2) {
                continue;
            }
            bucket.sort(compareDuplicateRows);
            const first = bucket[0];
            groups.push({
                entity: config.table === "record" ? "record"
                    : config.table === "deposit_bank" ? "bank"
                        : config.table === "deposit_record" ? "deposit"
                            : config.table === "salary_record" ? "salary"
                                : config.table === "annual_bonus" ? "bonus" : "budget",
                ids: bucket.map((row) => Number(row.id)),
                syncUuids: bucket.map((row) => String(row.syncUuid || "").toUpperCase()).filter(Boolean),
                remoteIds: bucket
                    .filter((row) => remoteSet.has(String(row.syncUuid || "").toUpperCase()))
                    .map((row) => Number(row.id)),
                count: bucket.length,
                title: config.title(first),
                subtitle: config.subtitle(first),
                key: `${config.table}|${key}`,
            });
        }
    }
    return {
        groups,
        duplicateCount: groups.reduce((total, group) => total + Math.max(0, group.count - 1), 0),
    };
}

function runUpdate(sql: string, params: any[]): Promise<void> {
    const db = getDb();
    return new Promise<void>((resolve, reject) => {
        db.run(sql, params, (error: Error | null) => {
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        });
    });
}

async function withTransaction<T>(action: () => Promise<T>): Promise<T> {
    await runUpdate("BEGIN IMMEDIATE", []);
    try {
        const result = await action();
        await runUpdate("COMMIT", []);
        return result;
    } catch (error) {
        try {
            await runUpdate("ROLLBACK", []);
        } catch (rollbackError) {
            logInfo("duplicate review rollback failed: " + rollbackError);
        }
        throw error;
    }
}

function timeOf(value: any): number {
    const time = new Date(Number(value) || 0).getTime();
    return isNaN(time) ? 0 : time;
}

function entityConfig(entity: DuplicateEntity): DuplicateConfig | undefined {
    return DUPLICATE_CONFIGS.find((config) => {
        if (entity === "record") return config.table === "record";
        if (entity === "bank") return config.table === "deposit_bank";
        if (entity === "deposit") return config.table === "deposit_record";
        if (entity === "salary") return config.table === "salary_record";
        if (entity === "bonus") return config.table === "annual_bonus";
        return config.table === "budget_item";
    });
}

async function rowsByIDs(table: string, ids: number[]): Promise<DuplicateRow[]> {
    if (ids.length === 0) {
        return [];
    }
    const placeholders = ids.map(() => "?").join(", ");
    return new Promise<DuplicateRow[]>((resolve, reject) => {
        getDb().all(
            `SELECT * FROM ${table} WHERE COALESCE(isDeleted, 0) = 0 AND id IN (${placeholders})`,
            ids,
            (error: Error | null, data: DuplicateRow[]) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(data || []);
                }
            }
        );
    });
}

async function mergeRemoteFieldsIntoLocal(table: string, keepId: number, remote: DuplicateRow, now: number): Promise<void> {
    const skip = new Set(["id", "syncUuid", "syncId", "isDeleted", "deletedAt", "originPlatform", "updatedAt"]);
    const columns = Object.keys(remote).filter((column) => !skip.has(column));
    if (columns.length === 0) {
        return;
    }
    const values = columns.map((column) => remote[column]);
    await runUpdate(
        `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")},
         updatedAt = ?, syncId = COALESCE(syncId, 0) + 1 WHERE id = ?`,
        [...values, Math.max(now, Number(remote.updatedAt) || 0), keepId]
    );
}

async function remapDeposits(duplicateIds: number[], keepId: number, now: number): Promise<void> {
    if (duplicateIds.length === 0) {
        return;
    }
    const placeholders = duplicateIds.map(() => "?").join(", ");
    const bankKeys = duplicateIds.map((id) => `c:${id}`);
    await runUpdate(
        `UPDATE deposit_record SET bankId = ?, bankKey = ?, updatedAt = ?, syncId = COALESCE(syncId, 0) + 1
         WHERE COALESCE(isDeleted, 0) = 0 AND (bankId IN (${placeholders}) OR bankKey IN (${placeholders}))`,
        [keepId, `c:${keepId}`, now, ...duplicateIds, ...bankKeys]
    );
}

export type DuplicateAction = "keep" | "merge" | "remove";

/** 按组处理：保留全部只记 ID；合并/移除保留最新一条，其余标记删除并写导出墓碑。分类不参与。 */
export async function resolveLegacySalaryDuplicates(
    groups: SalaryDuplicateGroup[],
    action: DuplicateAction | Record<string, DuplicateAction>
): Promise<{ changed: number; reviewedIDs: string[] }> {
    const now = Date.now();
    let changed = 0;
    const reviewedIDs = new Set<string>();
    const bankTombstoneIDs: string[] = [];

    await withTransaction(async () => {
        for (const group of Array.isArray(groups) ? groups : []) {
            const config = entityConfig(group.entity);
            if (!config) {
                continue;
            }
            const ids = (group.ids || []).map((id) => Number(id)).filter((id) => Number.isFinite(id));
            if (ids.length < 2) {
                continue;
            }
            const rows = await rowsByIDs(config.table, ids);
            if (rows.length < 2) {
                continue;
            }
            const groupAction: DuplicateAction = typeof action === "string"
                ? action
                : action[group.key] || "keep";
            if (groupAction === "keep") {
                // 保留全部只记录已确认的 ID 集合，不改数据、不写墓碑。
                for (const row of rows) {
                    const id = String(row.syncUuid || "").toUpperCase();
                    if (id) {
                        reviewedIDs.add(id);
                    }
                }
                continue;
            }
            rows.sort(compareDuplicateRows);
            const remoteIdSet = new Set((group.remoteIds || []).map((id) => Number(id)));
            const localRows = rows.filter((row) => !remoteIdSet.has(Number(row.id)));
            const remoteRows = rows.filter((row) => remoteIdSet.has(Number(row.id)));
            if (localRows.length > 1 && remoteRows.length > 0) {
                // 本地已有重复时，远端记录只吸收到最新本地行，不能把本地重复收口成一条。
                const keep = localRows[0];
                const source = remoteRows.sort(compareDuplicateRows)[0];
                if (timeOf(source.updatedAt) >= timeOf(keep.updatedAt)) {
                    await mergeRemoteFieldsIntoLocal(config.table, Number(keep.id), source, now);
                }
                const remoteIDs = remoteRows.map((row) => Number(row.id));
                if (group.entity === "bank") {
                    await remapDeposits(remoteIDs, Number(keep.id), now);
                }
                for (const id of remoteIDs) {
                    await runUpdate(
                        `UPDATE ${config.table} SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = COALESCE(syncId, 0) + 1 WHERE id = ?`,
                        [now, now, id]
                    );
                    changed += 1;
                }
                for (const row of remoteRows) {
                    const id = String(row.syncUuid || "").toUpperCase();
                    if (id) {
                        if (group.entity === "bank") {
                            bankTombstoneIDs.push(id);
                        }
                    }
                }
            } else {
                const keep = rows[0];
                const duplicateIDs = rows.slice(1).map((row) => Number(row.id));
                if (group.entity === "bank") {
                    await remapDeposits(duplicateIDs, Number(keep.id), now);
                }
                for (const id of duplicateIDs) {
                    await runUpdate(
                        `UPDATE ${config.table} SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = COALESCE(syncId, 0) + 1 WHERE id = ?`,
                        [now, now, id]
                    );
                    changed += 1;
                }
                if (group.entity === "bank") {
                    for (const row of rows.slice(1)) {
                        const id = String(row.syncUuid || "").toUpperCase();
                        if (id) {
                            bankTombstoneIDs.push(id);
                        }
                    }
                }
            }
            const after = await rowsByIDs(config.table, ids);
            for (const row of after) {
                const id = String(row.syncUuid || "").toUpperCase();
                if (id) {
                    reviewedIDs.add(id);
                }
            }
        }
    });

    // 数据库事务提交后再落墓碑文件，避免回滚后留下“已删除”标记。
    if (bankTombstoneIDs.length > 0) {
        const tombstones = readPersistedTombstones();
        for (const id of bankTombstoneIDs) {
            tombstones.push({ type: "bank", syncID: id, deletedAt: new Date(now).toISOString() });
        }
        try {
            writePersistedTombstones(tombstones);
        } catch (error) {
            // 墓碑文件写入失败不应把已提交的合并结果误报为失败；下次导出会重新生成墓碑。
            logInfo("persist bank tombstones failed: " + error);
        }
    }

    return { changed, reviewedIDs: Array.from(reviewedIDs) };
}
