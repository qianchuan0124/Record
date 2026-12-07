import fs from "fs";
import path from "path";
import { getDb, userDataPath, customCategoryPath, fetchOverviewSettings, saveOverviewSettings, clearOverviewSettingsCache } from "@/db/Database";
import {
    exportV2Payload,
    saveCategoryMetaFromList,
    SyncV2Payload,
    SyncTombstoneDTO,
    readPersistedTombstones,
    writePersistedTombstones,
    SYNC_TOMBSTONE_FILE,
} from "./SyncV2";
import { stableBankId, stableUuid, stableRecordId } from "./StableUUID";
import { presetByIcon, presetByName } from "@/configs/BankPresets";
import { logInfo } from "./Log";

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
    // 合并过程中自动处理掉的异常（例如重复 syncID 重新分配、同内容旧记录配对）
    warnings: string[];
}

interface ConflictResolutionInput {
    conflicts: SyncConflict[];
    choices: { [key: string]: boolean };
}

let dryRun = false;
let mergeQueue: Promise<void> = Promise.resolve();

async function withMergeLock<T>(task: () => Promise<T>): Promise<T> {
    const previous = mergeQueue;
    let release!: () => void;
    mergeQueue = new Promise<void>((resolve) => {
        release = resolve;
    });
    await previous;
    try {
        return await task();
    } finally {
        release();
    }
}

interface MergeContext {
    local: SyncV2Payload;
    remote: SyncV2Payload;
    base: SyncV2Payload | null;
    localTombstones: Map<string, SyncTombstoneDTO>;
    remoteTombstones: Map<string, SyncTombstoneDTO>;
    persistedTombstones: Map<string, SyncTombstoneDTO>;
    localKnown: Set<string>;
    report: SyncMergeReport;
}

function queryAll(sql: string, params: any[] = []): Promise<any[]> {
    return new Promise((resolve, reject) => {
        getDb().all(sql, params, (error: Error | null, rows: any[]) => {
            if (error) {
                reject(error);
            } else {
                resolve(rows || []);
            }
        });
    });
}

function run(sql: string, params: any[] = []): Promise<void> {
    if (dryRun) {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        getDb().run(sql, params, (error: Error | null) => {
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        });
    });
}

function timeOf(value: any): number {
    if (typeof value === "number") {
        return isFinite(value) ? value : 0;
    }
    if (value instanceof Date) {
        return value.getTime();
    }
    if (!value) {
        return 0;
    }
    const time = Date.parse(String(value));
    return isNaN(time) ? 0 : time;
}

function maxIso(left: string | null | undefined, right: string | null | undefined): string {
    return timeOf(left) >= timeOf(right) ? String(left || right || new Date().toISOString()) : String(right || left || new Date().toISOString());
}

function isDeleted(row: any): boolean {
    return !!row && (row.deletedAt || row.isDeleted);
}

function rememberDeletedRemote(ctx: MergeContext, type: string, remote: any, syncID: string): boolean {
    if (!remote || !remote.deletedAt) {
        return false;
    }
    const deletedAt = timeOf(remote.deletedAt);
    const key = tombstoneKey(type, syncID);
    const old = ctx.remoteTombstones.get(key);
    if (!old || deletedAt > timeOf(old.deletedAt)) {
        ctx.remoteTombstones.set(key, { type, syncID, deletedAt: new Date(deletedAt).toISOString() });
    }
    return true;
}

function tombstoneKey(type: string, syncID: string): string {
    return `${String(type || "").toLowerCase()}|${String(syncID || "").toUpperCase()}`;
}

function rememberPersistedTombstone(ctx: MergeContext, type: string, syncID: string, deletedAt: string) {
    const time = timeOf(deletedAt);
    if (!time) {
        return;
    }
    const key = tombstoneKey(type, syncID);
    const old = ctx.persistedTombstones.get(key);
    if (!old || time > timeOf(old.deletedAt)) {
        ctx.persistedTombstones.set(key, { type, syncID, deletedAt: new Date(time).toISOString() });
    }
}

function forgetSupersededTombstone(ctx: MergeContext, type: string, syncID: string, updatedAt: string) {
    const key = tombstoneKey(type, syncID);
    const stone = ctx.persistedTombstones.get(key);
    if (!stone || timeOf(updatedAt) <= timeOf(stone.deletedAt)) {
        return;
    }
    ctx.persistedTombstones.delete(key);
    ctx.localTombstones.delete(key);
}

function buildLocalKnown(ctx: MergeContext) {
    const add = (type: string, list: any[]) => {
        for (const item of list || []) {
            if (item && item.syncID) {
                ctx.localKnown.add(tombstoneKey(type, item.syncID));
            }
        }
    };
    add("record", ctx.local.records);
    add("category", ctx.local.categories);
    add("bank", ctx.local.customBanks);
    add("deposit", ctx.local.deposits);
    add("salary", ctx.local.salaries);
    add("bonus", ctx.local.bonuses);
    add("budget", ctx.local.budgets);
    for (const key of ctx.localTombstones.keys()) {
        ctx.localKnown.add(key);
    }
}

function persistUnknownRemoteTombstones(ctx: MergeContext) {
    for (const [key, stone] of ctx.remoteTombstones) {
        const localStone = ctx.localTombstones.get(key);
        if (ctx.localKnown.has(key) && (!localStone || timeOf(stone.deletedAt) <= timeOf(localStone.deletedAt))) {
            continue;
        }
        rememberPersistedTombstone(ctx, stone.type, stone.syncID, stone.deletedAt);
    }
}

function tombstoneMap(list: SyncTombstoneDTO[]): Map<string, SyncTombstoneDTO> {
    const map = new Map<string, SyncTombstoneDTO>();
    const cutoff = Date.now() - 5 * 365 * 24 * 60 * 60 * 1000;
    for (const item of list || []) {
        if (!item || !item.type || !item.syncID) {
            continue;
        }
        if (timeOf(item.deletedAt) < cutoff) {
            continue;
        }
        const key = tombstoneKey(item.type, item.syncID);
        const old = map.get(key);
        if (!old || timeOf(item.deletedAt) > timeOf(old.deletedAt)) {
            map.set(key, item);
        }
    }
    return map;
}

function platformFor(payload: SyncV2Payload, entityType: string, syncID: string, fallback: string): string {
    let list: any[] = [];
    switch (entityType) {
    case "record": list = payload.records || []; break;
    case "category": list = payload.categories || []; break;
    case "bank": list = payload.customBanks || []; break;
    case "deposit": list = payload.deposits || []; break;
    case "salary": list = payload.salaries || []; break;
    case "bonus": list = payload.bonuses || []; break;
    case "budget": list = payload.budgets || []; break;
    default: return payload.platform || fallback;
    }
    const item = list.find((row) => String(row.syncID || "") === syncID);
    return String(item && item.originPlatform || payload.platform || fallback);
}

function shortDate(value: any): string {
    const raw = String(value || "");
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        return raw.slice(0, 10);
    }
    const time = typeof value === "number" ? value : Date.parse(raw);
    if (!time || isNaN(time)) {
        return "日期未知";
    }
    return new Date(time).toISOString().slice(0, 10);
}

function money(value: any): string {
    return `¥${(Number(value) || 0).toFixed(2)}`;
}

function entityItem(payload: SyncV2Payload, entityType: string, syncID: string): any {
    let list: any[] = [];
    switch (entityType) {
    case "record": list = payload.records || []; break;
    case "category": list = payload.categories || []; break;
    case "bank": list = payload.customBanks || []; break;
    case "deposit": list = payload.deposits || []; break;
    case "salary": list = payload.salaries || []; break;
    case "bonus": list = payload.bonuses || []; break;
    case "budget": list = payload.budgets || []; break;
    default: return null;
    }
    return list.find((row) => String(row.syncID || "") === syncID) || null;
}

function entityInfo(ctx: MergeContext, entityType: string, syncID: string): { title: string; meta: string } {
    if (entityType === "setting") {
        return {
            title: syncID === "payroll" ? "工资设置" : "预算设置",
            meta: "同步设置项",
        };
    }
    const item = entityItem(ctx.local, entityType, syncID) || entityItem(ctx.remote, entityType, syncID);
    if (!item) {
        return { title: `${entityType} ${syncID}`, meta: "" };
    }
    switch (entityType) {
    case "record": {
        const type = item.typeRaw === "income" ? "收入" : "支出";
        const title = `账单 · ${shortDate(item.date)} · ${type} ${money(item.amount)}`;
        const meta = [item.category, item.subCategory, item.remark].filter((part) => String(part || "").trim()).join(" / ");
        return { title, meta };
    }
    case "category":
        return { title: `分类 · ${item.name || "未命名"}`, meta: item.parentName ? `父分类 ${item.parentName}` : "顶级分类" };
    case "bank":
        return { title: `银行 · ${item.name || "未命名"}`, meta: `颜色 ${item.colorHex || "默认"} · 排序 ${Number(item.order) || 0}` };
    case "deposit":
        return { title: `存款 · ${item.bankName || "未命名银行"}`, meta: `${money(item.amount)} · ${shortDate(item.startDate)} · ${Number(item.years) || 0} 年` };
    case "salary":
        return { title: `工资 · ${shortDate(item.date)}`, meta: `基本工资 ${money(item.baseSalary)} · 实发 ${money(Number(item.baseSalary) + Number(item.overtimePay) + Number(item.oneTimeBonus) - Number(item.socialInsurance) - Number(item.tax))}` };
    case "bonus":
        return { title: `年终奖 · ${shortDate(item.date)}`, meta: `奖金 ${money(item.bonus)} · 个税 ${money(item.tax)}` };
    case "budget":
        return { title: `预算 · ${item.name || "未命名"}`, meta: `金额 ${money(item.amount)}` };
    default:
        return { title: `${entityType} ${syncID}`, meta: "" };
    }
}

function conflict(ctx: MergeContext, entityType: string, syncID: string, field: string, label: string, local: any, remote: any) {
    const entity = entityInfo(ctx, entityType, syncID);
    ctx.report.conflicts.push({
        id: `${entityType}|${syncID}|${field}`,
        entityType,
        syncID,
        field,
        label,
        local: local === undefined || local === null ? "" : local,
        remote: remote === undefined || remote === null ? "" : remote,
        localPlatform: platformFor(ctx.local, entityType, syncID, "desktop"),
        remotePlatform: platformFor(ctx.remote, entityType, syncID, "ios"),
        entityTitle: entity.title,
        entityMeta: entity.meta,
        entityLocal: entityItem(ctx.local, entityType, syncID),
        entityRemote: entityItem(ctx.remote, entityType, syncID),
    });
}

// 「空值」判定：首次合并（没有 base）时，"本机没填"和"本机填了 X"不是冲突。
// 注意布尔值没有空的概念——false 是明确取值，不参与这条规则。
function isBlankValue(value: any): boolean {
    if (value === undefined || value === null) {
        return true;
    }
    if (typeof value === "string") {
        return value.trim() === "";
    }
    if (typeof value === "number") {
        return !isFinite(value);
    }
    if (Array.isArray(value)) {
        return value.length === 0;
    }
    return false;
}

function isBlankOrder(value: any): boolean {
    if (value === undefined || value === null) {
        return true;
    }
    if (typeof value === "number") {
        return !isFinite(value) || value === 0;
    }
    if (typeof value === "string") {
        return value.trim() === "";
    }
    return false;
}

function isBlankZero(value: any): boolean {
    if (value === undefined || value === null) {
        return true;
    }
    if (typeof value === "number") {
        return !isFinite(value) || value === 0;
    }
    if (typeof value === "string") {
        return value.trim() === "";
    }
    return false;
}

function mergeField<T>(ctx: MergeContext, entityType: string, syncID: string, field: string, label: string, local: T, remote: T, base: T | undefined, blank: (value: any) => boolean = isBlankValue): T {
    if (JSON.stringify(local) === JSON.stringify(remote)) {
        return local;
    }
    if (base === undefined) {
        // 首次合并（没有 base）：只有"两边都有值且不同"才算冲突，
        // 一边为空直接采用另一边的值，避免把"还没填"当成冲突。
        if (blank(local) && !blank(remote)) {
            return remote;
        }
        if (blank(remote) && !blank(local)) {
            return local;
        }
        conflict(ctx, entityType, syncID, field, label, local, remote);
        return local;
    }
    if (JSON.stringify(local) === JSON.stringify(base)) {
        return remote;
    }
    if (JSON.stringify(remote) === JSON.stringify(base)) {
        return local;
    }
    conflict(ctx, entityType, syncID, field, label, local, remote);
    return local;
}

function mergeTaxManual(local: boolean, remote: any, base: any): boolean {
    if (remote === undefined || remote === null) {
        return local;
    }
    const remoteManual = !!remote;
    if (remoteManual === local) {
        return local;
    }
    if (base === undefined || base === null) {
        return local || remoteManual;
    }
    const baseManual = !!base;
    if (local === baseManual) {
        return remoteManual;
    }
    if (remoteManual === baseManual) {
        return local;
    }
    return local;
}

function mergeDateField(
    ctx: MergeContext,
    entityType: string,
    syncID: string,
    field: string,
    label: string,
    local: string | null | undefined,
    remote: string | null | undefined,
    base: string | null | undefined
): string {
    const localTime = timeOf(local);
    const remoteTime = timeOf(remote);
    if (localTime === remoteTime) {
        return String(local || remote || "");
    }
    if (base === undefined) {
        // 首次合并同样遵循「一边为空不算冲突」：本机没有日期就采用远端。
        if (localTime === 0 && remoteTime !== 0) {
            return String(remote || "");
        }
        if (remoteTime === 0 && localTime !== 0) {
            return String(local || "");
        }
        conflict(ctx, entityType, syncID, field, label, local || "", remote || "");
        return String(local || "");
    }
    const baseTime = timeOf(base);
    if (baseTime === localTime) {
        return String(remote || "");
    }
    if (baseTime === remoteTime) {
        return String(local || "");
    }
    conflict(ctx, entityType, syncID, field, label, local || "", remote || "");
    return String(local || "");
}

// 分类的展示类元数据（图标 / 颜色 / 排序）不参与冲突判定：
// 两端各自有一套默认值（iOS 用单汉字图标 + 主题色 + 固定序号，桌面 category-custom.json
// 只有 label/value），这些差异不构成"用户改动"，报冲突只会淹没真正需要确认的字段。
// 取值规则：有 base 时按三方合并跟随远端改动；没有 base 时按 B —— 本机为空才采用远端。
function mergeCategoryMetaField<T>(
    syncID: string,
    local: T,
    remote: T,
    base: T | undefined,
    blank: (value: T) => boolean
): T {
    if (JSON.stringify(local) === JSON.stringify(remote)) {
        return local;
    }
    if (base !== undefined) {
        if (JSON.stringify(local) === JSON.stringify(base)) {
            return remote;
        }
        if (JSON.stringify(remote) === JSON.stringify(base)) {
            return local;
        }
        return local;
    }
    if (blank(local) && !blank(remote)) {
        return remote;
    }
    return local;
}

function remoteTombstoneFor(ctx: MergeContext, type: string, syncID: string): SyncTombstoneDTO | undefined {
    return ctx.remoteTombstones.get(tombstoneKey(type, syncID));
}

function baseHasTombstone(ctx: MergeContext, type: string, syncID: string): boolean {
    const values = (ctx.base && ctx.base.tombstones) || [];
    const key = tombstoneKey(type, syncID);
    return values.some((item) => !!item && tombstoneKey(item.type, item.syncID) === key);
}

function localTombstoneFor(ctx: MergeContext, type: string, syncID: string): SyncTombstoneDTO | undefined {
    return ctx.localTombstones.get(tombstoneKey(type, syncID));
}

function isSuppressed(ctx: MergeContext, type: string, syncID: string, updatedAt: string | null | undefined): boolean {
    const stone = localTombstoneFor(ctx, type, syncID);
    return !!stone && timeOf(stone.deletedAt) >= timeOf(updatedAt);
}

async function applyRecordTombstone(ctx: MergeContext, syncID: string, deletedAt: string) {
    const row = await queryAll("SELECT id, updatedAt, isDeleted FROM record WHERE syncUuid = ?", [syncID]);
    if (row.length === 0) {
        return;
    }
    const local = row[0];
    if (timeOf(local.updatedAt) > timeOf(deletedAt)) {
        conflict(ctx, "record", syncID, "deleted", "账单删除", "保留本机修改", "删除");
        return;
    }
    await run(
        "UPDATE record SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?",
        [timeOf(deletedAt), timeOf(deletedAt), local.id]
    );
    ctx.report.deletedRecords += 1;
}

async function mergeRecords(ctx: MergeContext) {
    const localRows = await queryAll("SELECT id, syncUuid, updatedAt, date, amount, type, category, subCategory, remark, countInBudget FROM record WHERE isDeleted = 0 AND syncUuid IS NOT NULL", []);
    const localById = new Map<string, any>();
    for (const row of localRows) {
        localById.set(String(row.syncUuid), row);
    }
    const remoteById = new Map<string, any>();
    for (const row of ctx.remote.records || []) {
        if (row.syncID) {
            remoteById.set(String(row.syncID), row);
        }
    }
    const baseById = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.records) || []) {
        if (row.syncID) {
            baseById.set(String(row.syncID), row);
        }
    }

    for (const remote of remoteById.values()) {
        const syncID = String(remote.syncID);
        if (remote.deletedAt) {
            const stone = remoteTombstoneFor(ctx, "record", syncID);
            if (!stone || timeOf(remote.deletedAt) > timeOf(stone.deletedAt)) {
                ctx.remoteTombstones.set(tombstoneKey("record", syncID), { type: "record", syncID, deletedAt: remote.deletedAt });
            }
            continue;
        }
        forgetSupersededTombstone(ctx, "record", syncID, remote.updatedAt);
        const localStone = localTombstoneFor(ctx, "record", syncID);
        if (localStone && timeOf(localStone.deletedAt) >= timeOf(remote.updatedAt)) {
            continue;
        }
        const remoteStone = remoteTombstoneFor(ctx, "record", syncID);
        if (remoteStone && timeOf(remoteStone.deletedAt) >= timeOf(remote.updatedAt)) {
            continue;
        }
        const local = localById.get(syncID);
        const base = baseById.get(syncID);
        if (!local) {
            const deleted = await queryAll("SELECT id FROM record WHERE syncUuid = ? LIMIT 1", [syncID]);
            const recordValues = [
                timeOf(remote.updatedAt),
                remote.originPlatform || ctx.remote.platform || "ios",
                timeOf(remote.date),
                Number(remote.amount) || 0,
                remote.typeRaw === "income" ? "收入" : "支出",
                remote.category || "",
                remote.subCategory || "",
                remote.remark || "",
                remote.countInBudget === false ? 0 : 1,
            ];
            if (deleted.length > 0) {
                await run(
                    `UPDATE record SET updatedAt = ?, deletedAt = NULL, originPlatform = ?, date = ?, amount = ?, type = ?,
                     category = ?, subCategory = ?, remark = ?, countInBudget = ?, isDeleted = 0, syncId = syncId + 1 WHERE id = ?`,
                    [...recordValues, deleted[0].id]
                );
                ctx.report.updatedRecords += 1;
            } else {
                await run(
                    `INSERT INTO record (updatedAt, originPlatform, date, amount, type, category, subCategory, remark, countInBudget, isDeleted, syncUuid)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
                    [...recordValues, syncID]
                );
                ctx.report.insertedRecords += 1;
            }
            continue;
        }
        const merged = {
            date: mergeDateField(ctx, "record", syncID, "date", "日期", new Date(Number(local.date)).toISOString(), remote.date, base ? base.date : undefined),
            amount: mergeField(ctx, "record", syncID, "amount", "金额", Number(local.amount) || 0, Number(remote.amount) || 0, base ? Number(base.amount) : undefined),
            typeRaw: mergeField(ctx, "record", syncID, "typeRaw", "类型", local.type === "收入" ? "income" : "expense", remote.typeRaw, base ? base.typeRaw : undefined),
            category: mergeField(ctx, "record", syncID, "category", "分类", String(local.category || ""), String(remote.category || ""), base ? base.category : undefined),
            subCategory: mergeField(ctx, "record", syncID, "subCategory", "子分类", String(local.subCategory || ""), String(remote.subCategory || ""), base ? base.subCategory : undefined),
            remark: mergeField(ctx, "record", syncID, "remark", "备注", String(local.remark || ""), String(remote.remark || ""), base ? base.remark : undefined),
            countInBudget: mergeField(ctx, "record", syncID, "countInBudget", "计入预算", Number(local.countInBudget === undefined || local.countInBudget === null ? 1 : local.countInBudget) !== 0, remote.countInBudget !== false, base ? base.countInBudget : undefined),
        };
        const localDateIso = new Date(Number(local.date)).toISOString();
        const localTypeRaw = local.type === "收入" ? "income" : "expense";
        const changed = timeOf(merged.date) !== timeOf(localDateIso) ||
            Number(merged.amount) !== Number(local.amount) ||
            merged.typeRaw !== localTypeRaw ||
            String(merged.category || "") !== String(local.category || "") ||
            String(merged.subCategory || "") !== String(local.subCategory || "") ||
            String(merged.remark || "") !== String(local.remark || "") ||
            (merged.countInBudget ? 1 : 0) !== (Number(local.countInBudget === undefined || local.countInBudget === null ? 1 : local.countInBudget) !== 0 ? 1 : 0);
        const nextUpdatedAt = Math.max(timeOf(local.updatedAt), timeOf(remote.updatedAt));
        if (!changed && nextUpdatedAt === timeOf(local.updatedAt)) {
            continue;
        }
        await run(
            `UPDATE record SET date = ?, amount = ?, type = ?, category = ?, subCategory = ?, remark = ?, countInBudget = ?,
             updatedAt = ?, originPlatform = ?, syncId = syncId + 1 WHERE id = ?`,
            [
                timeOf(merged.date),
                merged.amount,
                merged.typeRaw === "income" ? "收入" : "支出",
                merged.category,
                merged.subCategory,
                merged.remark,
                merged.countInBudget ? 1 : 0,
                nextUpdatedAt,
                local.originPlatform || remote.originPlatform || ctx.remote.platform || "desktop",
                local.id,
            ]
        );
        if (changed) {
            ctx.report.updatedRecords += 1;
        }
    }

    for (const [syncID, local] of localById) {
        const remoteStone = remoteTombstoneFor(ctx, "record", syncID);
        if (!remoteStone || baseHasTombstone(ctx, "record", syncID)) {
            continue;
        }
        if (timeOf(local.updatedAt) > timeOf(remoteStone.deletedAt)) {
            conflict(ctx, "record", syncID, "deleted", "账单删除", "保留本机修改", "删除");
        } else {
            await applyRecordTombstone(ctx, syncID, remoteStone.deletedAt);
        }
    }
}

async function mergeBanks(ctx: MergeContext) {
    const localRows = await queryAll("SELECT id, syncUuid, updatedAt, name, icon, colorHex, sortOrder, originPlatform FROM deposit_bank WHERE isDeleted = 0 AND syncUuid IS NOT NULL", []);
    const localById = new Map<string, any>();
    for (const row of localRows) {
        localById.set(String(row.syncUuid), row);
    }
    const remoteById = new Map<string, any>();
    for (const row of ctx.remote.customBanks || []) {
        if (row.syncID) {
            remoteById.set(String(row.syncID), row);
        }
    }
    const baseById = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.customBanks) || []) {
        if (row.syncID) {
            baseById.set(String(row.syncID), row);
        }
    }
    for (const remote of remoteById.values()) {
        const syncID = String(remote.syncID);
        if (rememberDeletedRemote(ctx, "bank", remote, syncID)) {
            continue;
        }
        forgetSupersededTombstone(ctx, "bank", syncID, remote.updatedAt);
        if (isSuppressed(ctx, "bank", syncID, remote.updatedAt)) {
            continue;
        }
        const local = localById.get(syncID);
        const base = baseById.get(syncID);
        if (!local && !String(remote.name || "").trim()) {
            continue;
        }
        if (!local) {
            const bankValues = [
                timeOf(remote.updatedAt),
                remote.originPlatform || ctx.remote.platform || "ios",
                remote.name || "",
                remote.icon || "",
                remote.colorHex || "",
                Number(remote.order) || 0,
            ];
            const deleted = await queryAll("SELECT id FROM deposit_bank WHERE syncUuid = ? LIMIT 1", [syncID]);
            if (deleted.length > 0) {
                await run(
                    "UPDATE deposit_bank SET updatedAt = ?, deletedAt = NULL, originPlatform = ?, name = ?, icon = ?, colorHex = ?, sortOrder = ?, isDeleted = 0, syncId = syncId + 1 WHERE id = ?",
                    [...bankValues, deleted[0].id]
                );
                ctx.report.updatedBanks += 1;
            } else {
                await run(
                    "INSERT INTO deposit_bank (updatedAt, originPlatform, name, icon, colorHex, sortOrder, isDeleted, syncUuid) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
                    [...bankValues, syncID]
                );
                ctx.report.insertedBanks += 1;
            }
            continue;
        }
        const name = String(remote.name || "").trim()
            ? mergeField(ctx, "bank", syncID, "name", "银行名称", String(local.name || ""), String(remote.name || ""), base ? base.name : undefined)
            : String(local.name || "");
        const icon = mergeField(ctx, "bank", syncID, "icon", "银行图标", String(local.icon || ""), String(remote.icon || ""), base ? base.icon : undefined);
        const colorHex = mergeField(ctx, "bank", syncID, "colorHex", "银行颜色", String(local.colorHex || ""), String(remote.colorHex || ""), base ? base.colorHex : undefined);
        const order = mergeField(ctx, "bank", syncID, "order", "银行排序", Number(local.sortOrder) || 0, Number(remote.order) || 0, base ? Number(base.order) : undefined, isBlankOrder);
        const changed = name !== String(local.name || "") || icon !== String(local.icon || "") || colorHex !== String(local.colorHex || "") || Number(order) !== Number(local.sortOrder || 0);
        const nextUpdatedAt = Math.max(timeOf(local.updatedAt), timeOf(remote.updatedAt));
        if (!changed && nextUpdatedAt === timeOf(local.updatedAt)) {
            continue;
        }
        await run(
            "UPDATE deposit_bank SET name = ?, icon = ?, colorHex = ?, sortOrder = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?",
            [name, icon, colorHex, order, nextUpdatedAt, local.id]
        );
        if (changed) {
            ctx.report.updatedBanks += 1;
        }
    }
    for (const [syncID, local] of localById) {
        const remoteStone = remoteTombstoneFor(ctx, "bank", syncID);
        if (!remoteStone || baseHasTombstone(ctx, "bank", syncID)) {
            continue;
        }
        if (timeOf(local.updatedAt) > timeOf(remoteStone.deletedAt)) {
            conflict(ctx, "bank", syncID, "deleted", "银行删除", "保留本机修改", "删除");
        } else {
            await run("UPDATE deposit_bank SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?", [timeOf(remoteStone.deletedAt), timeOf(remoteStone.deletedAt), local.id]);
        }
    }
}

function resolveLocalDepositBankName(bankName: any, bankKey: any): string {
    const name = String(bankName || "").trim();
    if (name) {
        return name;
    }
    const key = String(bankKey || "");
    if (key.startsWith("b:")) {
        const preset = presetByIcon(key.slice(2));
        if (preset) {
            return preset.name;
        }
    }
    return "";
}

async function bankTargetForName(name: string): Promise<{ bankId: number; bankKey: string }> {
    const text = String(name || "").trim();
    const preset = presetByName(text);
    if (preset) {
        return { bankId: 0, bankKey: `b:${preset.icon}` };
    }
    if (!text) {
        return { bankId: 0, bankKey: "" };
    }
    const bankId = await bankNameByIdOrCreate(text);
    return { bankId, bankKey: bankId ? `c:${bankId}` : `n:${text}` };
}

async function bankNameByIdOrCreate(name: string, syncID?: string): Promise<number> {
    const existing = await queryAll("SELECT id FROM deposit_bank WHERE name = ? AND isDeleted = 0 LIMIT 1", [name]);
    if (existing.length > 0) {
        return Number(existing[0].id);
    }
    const id = syncID || stableBankId(name);
    const deleted = await queryAll(
        "SELECT id FROM deposit_bank WHERE syncUuid = ? OR name = ? ORDER BY isDeleted ASC, id ASC LIMIT 1",
        [id, name]
    );
    if (deleted.length > 0) {
        await run(
            "UPDATE deposit_bank SET name = ?, isDeleted = 0, deletedAt = NULL, updatedAt = ?, syncId = syncId + 1 WHERE id = ?",
            [name, Date.now(), deleted[0].id]
        );
        return Number(deleted[0].id);
    }
    await run(
        "INSERT INTO deposit_bank (syncUuid, updatedAt, deletedAt, originPlatform, name, icon, colorHex, sortOrder, isDeleted) VALUES (?, ?, NULL, 'desktop', ?, '', '', 999, 0)",
        [id, Date.now(), name]
    );
    const created = await queryAll("SELECT id FROM deposit_bank WHERE syncUuid = ? LIMIT 1", [id]);
    return created.length > 0 ? Number(created[0].id) : 0;
}

async function mergeDeposits(ctx: MergeContext) {
    const localRows = await queryAll("SELECT d.id, d.syncUuid, d.updatedAt, d.startDate, d.amount, d.years, d.rate, d.interest, d.sortOrder, d.bankId, d.bankKey, COALESCE(b.name, '') AS bankName FROM deposit_record d LEFT JOIN deposit_bank b ON b.id = CASE WHEN d.bankKey LIKE 'c:%' THEN CAST(substr(d.bankKey, 3) AS INTEGER) ELSE d.bankId END WHERE d.isDeleted = 0 AND d.syncUuid IS NOT NULL", []);
    const localById = new Map<string, any>();
    for (const row of localRows) {
        row.bankName = resolveLocalDepositBankName(row.bankName, row.bankKey);
        localById.set(String(row.syncUuid), row);
    }
    const remoteById = new Map<string, any>();
    for (const row of ctx.remote.deposits || []) {
        if (row.syncID) {
            remoteById.set(String(row.syncID), row);
        }
    }
    const baseById = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.deposits) || []) {
        if (row.syncID) {
            baseById.set(String(row.syncID), row);
        }
    }
    for (const remote of remoteById.values()) {
        const syncID = String(remote.syncID);
        if (rememberDeletedRemote(ctx, "deposit", remote, syncID)) {
            continue;
        }
        forgetSupersededTombstone(ctx, "deposit", syncID, remote.updatedAt);
        if (isSuppressed(ctx, "deposit", syncID, remote.updatedAt)) {
            continue;
        }
        const local = localById.get(syncID);
        const base = baseById.get(syncID);
        if (!local) {
            const bankName = String(remote.bankName || "");
            const bank = await bankTargetForName(bankName);
            const bankId = bank.bankId;
            const bankKey = bank.bankKey;
            const depositValues = [
                timeOf(remote.updatedAt),
                remote.originPlatform || ctx.remote.platform || "ios",
                bankId,
                bankKey,
                timeOf(remote.startDate),
                Number(remote.amount) || 0,
                Number(remote.years) || 0,
                Number(remote.rate) || 0,
                Number(remote.interest) || 0,
                Number(remote.order) || 0,
            ];
            const deleted = await queryAll("SELECT id FROM deposit_record WHERE syncUuid = ? LIMIT 1", [syncID]);
            if (deleted.length > 0) {
                await run(
                    `UPDATE deposit_record SET updatedAt = ?, deletedAt = NULL, originPlatform = ?, bankId = ?, bankKey = ?, startDate = ?, amount = ?, years = ?, rate = ?, interest = ?, sortOrder = ?, isDeleted = 0, syncId = syncId + 1 WHERE id = ?`,
                    [...depositValues, deleted[0].id]
                );
                ctx.report.updatedDeposits += 1;
            } else {
                await run(
                    `INSERT INTO deposit_record (updatedAt, originPlatform, bankId, bankKey, startDate, amount, years, rate, interest, sortOrder, isDeleted, syncUuid)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
                    [...depositValues, syncID]
                );
                ctx.report.insertedDeposits += 1;
            }
            continue;
        }
        const mergedBankName = mergeField(ctx, "deposit", syncID, "bankName", "银行", String(local.bankName || ""), String(remote.bankName || ""), base ? base.bankName : undefined);
        const bankName = String(remote.bankName || "").trim() ? mergedBankName : String(local.bankName || "");
        const startDate = mergeDateField(ctx, "deposit", syncID, "startDate", "起存日", new Date(Number(local.startDate)).toISOString(), remote.startDate, base ? base.startDate : undefined);
        const amount = mergeField(ctx, "deposit", syncID, "amount", "本金", Number(local.amount) || 0, Number(remote.amount) || 0, base ? Number(base.amount) : undefined);
        const years = mergeField(ctx, "deposit", syncID, "years", "存期", Number(local.years) || 0, Number(remote.years) || 0, base ? Number(base.years) : undefined, isBlankZero);
        const rate = mergeField(ctx, "deposit", syncID, "rate", "利率", Number(local.rate) || 0, Number(remote.rate) || 0, base ? Number(base.rate) : undefined, isBlankZero);
        const interest = mergeField(ctx, "deposit", syncID, "interest", "利息", Number(local.interest) || 0, Number(remote.interest) || 0, base ? Number(base.interest) : undefined);
        const order = mergeField(ctx, "deposit", syncID, "order", "排序", Number(local.sortOrder) || 0, Number(remote.order) || 0, base ? Number(base.order) : undefined, isBlankOrder);
        const changed = bankName !== String(local.bankName || "") || timeOf(startDate) !== timeOf(new Date(Number(local.startDate)).toISOString()) || Number(amount) !== Number(local.amount || 0) || Number(years) !== Number(local.years || 0) || Number(rate) !== Number(local.rate || 0) || Number(interest) !== Number(local.interest || 0) || Number(order) !== Number(local.sortOrder || 0);
        const nextUpdatedAt = Math.max(timeOf(local.updatedAt), timeOf(remote.updatedAt));
        if (!changed && nextUpdatedAt === timeOf(local.updatedAt)) {
            continue;
        }
        const bank = String(bankName || "").trim()
            ? await bankTargetForName(bankName)
            : { bankId: Number(local.bankId) || 0, bankKey: String(local.bankKey || "") };
        await run(
            `UPDATE deposit_record SET bankId = ?, bankKey = ?, startDate = ?, amount = ?, years = ?, rate = ?, interest = ?, sortOrder = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?`,
            [bank.bankId, bank.bankKey, timeOf(startDate), amount, years, rate, interest, order, nextUpdatedAt, local.id]
        );
        if (changed) {
            ctx.report.updatedDeposits += 1;
        }
    }
    for (const [syncID, local] of localById) {
        const remoteStone = remoteTombstoneFor(ctx, "deposit", syncID);
        if (!remoteStone || baseHasTombstone(ctx, "deposit", syncID)) {
            continue;
        }
        if (timeOf(local.updatedAt) > timeOf(remoteStone.deletedAt)) {
            conflict(ctx, "deposit", syncID, "deleted", "存款删除", "保留本机修改", "删除");
        } else {
            await run("UPDATE deposit_record SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?", [timeOf(remoteStone.deletedAt), timeOf(remoteStone.deletedAt), local.id]);
        }
    }
}

async function applyPayrollTombstone(table: string, type: string, ctx: MergeContext, localById: Map<string, any>) {
    for (const [syncID, local] of localById) {
        const stone = remoteTombstoneFor(ctx, type, syncID);
        if (!stone || baseHasTombstone(ctx, type, syncID)) {
            continue;
        }
        if (timeOf(local.updatedAt) > timeOf(stone.deletedAt)) {
            conflict(ctx, type, syncID, "deleted", `${type} 删除`, "保留本机修改", "删除");
        } else {
            await run(`UPDATE ${table} SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?`, [timeOf(stone.deletedAt), timeOf(stone.deletedAt), local.id]);
        }
    }
}

async function mergePayroll(ctx: MergeContext) {
    const localSalaries = await queryAll("SELECT id, syncUuid, updatedAt, date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, taxManual FROM salary_record WHERE isDeleted = 0 AND syncUuid IS NOT NULL", []);
    const localSalaryById = new Map<string, any>();
    for (const row of localSalaries) {
        localSalaryById.set(String(row.syncUuid), row);
    }
    const baseSalaryById = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.salaries) || []) {
        if (row.syncID) {
            baseSalaryById.set(String(row.syncID), row);
        }
    }
    for (const remote of ctx.remote.salaries || []) {
        const syncID = String(remote.syncID || "");
        if (!syncID) {
            continue;
        }
        if (rememberDeletedRemote(ctx, "salary", remote, syncID)) {
            continue;
        }
        forgetSupersededTombstone(ctx, "salary", syncID, remote.updatedAt);
        if (isSuppressed(ctx, "salary", syncID, remote.updatedAt)) {
            continue;
        }
        const local = localSalaryById.get(syncID);
        const base = baseSalaryById.get(syncID);
        if (!local) {
            const netPay = Number(remote.baseSalary) + Number(remote.overtimePay) + Number(remote.oneTimeBonus) - Number(remote.socialInsurance) - Number(remote.tax);
            const salaryValues = [
                timeOf(remote.updatedAt),
                remote.originPlatform || ctx.remote.platform || "ios",
                timeOf(remote.date),
                Number(remote.baseSalary) || 0,
                Number(remote.overtimePay) || 0,
                Number(remote.oneTimeBonus) || 0,
                Number(remote.socialInsurance) || 0,
                Number(remote.tax) || 0,
                Number(remote.taxRate) || 0,
                netPay,
                remote.taxManual === true ? 1 : 0,
            ];
            const deleted = await queryAll("SELECT id FROM salary_record WHERE syncUuid = ? LIMIT 1", [syncID]);
            if (deleted.length > 0) {
                await run(
                    "UPDATE salary_record SET updatedAt = ?, deletedAt = NULL, originPlatform = ?, date = ?, baseSalary = ?, overtimePay = ?, oneTimeBonus = ?, socialInsurance = ?, tax = ?, taxRate = ?, netPay = ?, taxManual = ?, isDeleted = 0, syncId = syncId + 1 WHERE id = ?",
                    [...salaryValues, deleted[0].id]
                );
                ctx.report.updatedPayroll += 1;
            } else {
                await run(
                    "INSERT INTO salary_record (updatedAt, originPlatform, date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, netPay, taxManual, isDeleted, syncUuid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
                    [...salaryValues, syncID]
                );
                ctx.report.insertedPayroll += 1;
            }
            continue;
        }
        const date = mergeDateField(ctx, "salary", syncID, "date", "日期", new Date(Number(local.date)).toISOString(), remote.date, base ? base.date : undefined);
        const baseSalary = mergeField(ctx, "salary", syncID, "baseSalary", "基本工资", Number(local.baseSalary) || 0, Number(remote.baseSalary) || 0, base ? Number(base.baseSalary) : undefined);
        const overtimePay = mergeField(ctx, "salary", syncID, "overtimePay", "加班费", Number(local.overtimePay) || 0, Number(remote.overtimePay) || 0, base ? Number(base.overtimePay) : undefined);
        const oneTimeBonus = mergeField(ctx, "salary", syncID, "oneTimeBonus", "一次性奖金", Number(local.oneTimeBonus) || 0, Number(remote.oneTimeBonus) || 0, base ? Number(base.oneTimeBonus) : undefined);
        const socialInsurance = mergeField(ctx, "salary", syncID, "socialInsurance", "五险一金", Number(local.socialInsurance) || 0, Number(remote.socialInsurance) || 0, base ? Number(base.socialInsurance) : undefined);
        const tax = mergeField(ctx, "salary", syncID, "tax", "个税", Number(local.tax) || 0, Number(remote.tax) || 0, base ? Number(base.tax) : undefined);
        const taxRate = mergeField(ctx, "salary", syncID, "taxRate", "税率", Number(local.taxRate) || 0, Number(remote.taxRate) || 0, base ? Number(base.taxRate) : undefined, isBlankZero);
        const taxManual = mergeTaxManual(Number(local.taxManual) === 1, remote.taxManual, base ? base.taxManual : undefined);
        const netPay = baseSalary + overtimePay + oneTimeBonus - socialInsurance - tax;
        const changed = timeOf(date) !== timeOf(new Date(Number(local.date)).toISOString()) || baseSalary !== Number(local.baseSalary || 0) || overtimePay !== Number(local.overtimePay || 0) || oneTimeBonus !== Number(local.oneTimeBonus || 0) || socialInsurance !== Number(local.socialInsurance || 0) || tax !== Number(local.tax || 0) || taxRate !== Number(local.taxRate || 0) || taxManual !== (Number(local.taxManual) === 1);
        const nextUpdatedAt = Math.max(timeOf(local.updatedAt), timeOf(remote.updatedAt));
        if (!changed && nextUpdatedAt === timeOf(local.updatedAt)) {
            continue;
        }
        await run(
            "UPDATE salary_record SET date = ?, baseSalary = ?, overtimePay = ?, oneTimeBonus = ?, socialInsurance = ?, tax = ?, taxRate = ?, netPay = ?, taxManual = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?",
            [timeOf(date), baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, netPay, taxManual ? 1 : 0, nextUpdatedAt, local.id]
        );
        if (changed) {
            ctx.report.updatedPayroll += 1;
        }
    }
    await applyPayrollTombstone("salary_record", "salary", ctx, localSalaryById);

    const localBonuses = await queryAll("SELECT id, syncUuid, updatedAt, date, bonus, tax, taxRate FROM annual_bonus WHERE isDeleted = 0 AND syncUuid IS NOT NULL", []);
    const localBonusById = new Map<string, any>();
    for (const row of localBonuses) {
        localBonusById.set(String(row.syncUuid), row);
    }
    const baseBonusById = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.bonuses) || []) {
        if (row.syncID) {
            baseBonusById.set(String(row.syncID), row);
        }
    }
    for (const remote of ctx.remote.bonuses || []) {
        const syncID = String(remote.syncID || "");
        if (!syncID) {
            continue;
        }
        if (rememberDeletedRemote(ctx, "bonus", remote, syncID)) {
            continue;
        }
        forgetSupersededTombstone(ctx, "bonus", syncID, remote.updatedAt);
        if (isSuppressed(ctx, "bonus", syncID, remote.updatedAt)) {
            continue;
        }
        const local = localBonusById.get(syncID);
        const base = baseBonusById.get(syncID);
        if (!local) {
            const netPay = Number(remote.bonus) - Number(remote.tax);
            const bonusValues = [
                timeOf(remote.updatedAt),
                remote.originPlatform || ctx.remote.platform || "ios",
                timeOf(remote.date),
                Number(remote.bonus) || 0,
                Number(remote.tax) || 0,
                Number(remote.taxRate) || 0,
                netPay,
            ];
            const deleted = await queryAll("SELECT id FROM annual_bonus WHERE syncUuid = ? LIMIT 1", [syncID]);
            if (deleted.length > 0) {
                await run(
                    "UPDATE annual_bonus SET updatedAt = ?, deletedAt = NULL, originPlatform = ?, date = ?, bonus = ?, tax = ?, taxRate = ?, netPay = ?, isDeleted = 0, syncId = syncId + 1 WHERE id = ?",
                    [...bonusValues, deleted[0].id]
                );
                ctx.report.updatedPayroll += 1;
            } else {
                await run(
                    "INSERT INTO annual_bonus (updatedAt, originPlatform, date, bonus, tax, taxRate, netPay, isDeleted, syncUuid) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
                    [...bonusValues, syncID]
                );
                ctx.report.insertedPayroll += 1;
            }
            continue;
        }
        const date = mergeDateField(ctx, "bonus", syncID, "date", "日期", new Date(Number(local.date)).toISOString(), remote.date, base ? base.date : undefined);
        const bonus = mergeField(ctx, "bonus", syncID, "bonus", "奖金", Number(local.bonus) || 0, Number(remote.bonus) || 0, base ? Number(base.bonus) : undefined);
        const tax = mergeField(ctx, "bonus", syncID, "tax", "个税", Number(local.tax) || 0, Number(remote.tax) || 0, base ? Number(base.tax) : undefined);
        const taxRate = mergeField(ctx, "bonus", syncID, "taxRate", "税率", Number(local.taxRate) || 0, Number(remote.taxRate) || 0, base ? Number(base.taxRate) : undefined, isBlankZero);
        const changed = timeOf(date) !== timeOf(new Date(Number(local.date)).toISOString()) || bonus !== Number(local.bonus || 0) || tax !== Number(local.tax || 0) || taxRate !== Number(local.taxRate || 0);
        const nextUpdatedAt = Math.max(timeOf(local.updatedAt), timeOf(remote.updatedAt));
        if (!changed && nextUpdatedAt === timeOf(local.updatedAt)) {
            continue;
        }
        await run(
            "UPDATE annual_bonus SET date = ?, bonus = ?, tax = ?, taxRate = ?, netPay = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?",
            [timeOf(date), bonus, tax, taxRate, bonus - tax, nextUpdatedAt, local.id]
        );
        if (changed) {
            ctx.report.updatedPayroll += 1;
        }
    }
    await applyPayrollTombstone("annual_bonus", "bonus", ctx, localBonusById);

    const localBudgets = await queryAll("SELECT id, syncUuid, updatedAt, name, amount FROM budget_item WHERE isDeleted = 0 AND syncUuid IS NOT NULL", []);
    const localBudgetById = new Map<string, any>();
    for (const row of localBudgets) {
        localBudgetById.set(String(row.syncUuid), row);
    }
    const baseBudgetById = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.budgets) || []) {
        if (row.syncID) {
            baseBudgetById.set(String(row.syncID), row);
        }
    }
    for (const remote of ctx.remote.budgets || []) {
        const syncID = String(remote.syncID || "");
        if (!syncID) {
            continue;
        }
        if (rememberDeletedRemote(ctx, "budget", remote, syncID)) {
            continue;
        }
        forgetSupersededTombstone(ctx, "budget", syncID, remote.updatedAt);
        if (isSuppressed(ctx, "budget", syncID, remote.updatedAt)) {
            continue;
        }
        const local = localBudgetById.get(syncID);
        const base = baseBudgetById.get(syncID);
        if (!local) {
            const budgetValues = [
                timeOf(remote.updatedAt),
                remote.originPlatform || ctx.remote.platform || "ios",
                remote.name || "",
                Number(remote.amount) || 0,
            ];
            const deleted = await queryAll("SELECT id FROM budget_item WHERE syncUuid = ? LIMIT 1", [syncID]);
            if (deleted.length > 0) {
                await run(
                    "UPDATE budget_item SET updatedAt = ?, deletedAt = NULL, originPlatform = ?, name = ?, amount = ?, isDeleted = 0, syncId = syncId + 1 WHERE id = ?",
                    [...budgetValues, deleted[0].id]
                );
                ctx.report.updatedBudgets += 1;
            } else {
                await run(
                    "INSERT INTO budget_item (updatedAt, originPlatform, name, amount, isDeleted, syncUuid) VALUES (?, ?, ?, ?, 0, ?)",
                    [...budgetValues, syncID]
                );
                ctx.report.insertedBudgets += 1;
            }
            continue;
        }
        const name = mergeField(ctx, "budget", syncID, "name", "预算名称", String(local.name || ""), String(remote.name || ""), base ? base.name : undefined);
        const amount = mergeField(ctx, "budget", syncID, "amount", "预算金额", Number(local.amount) || 0, Number(remote.amount) || 0, base ? Number(base.amount) : undefined);
        const changed = name !== String(local.name || "") || Number(amount) !== Number(local.amount || 0);
        const nextUpdatedAt = Math.max(timeOf(local.updatedAt), timeOf(remote.updatedAt));
        if (!changed && nextUpdatedAt === timeOf(local.updatedAt)) {
            continue;
        }
        await run(
            "UPDATE budget_item SET name = ?, amount = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?",
            [name, amount, nextUpdatedAt, local.id]
        );
        if (changed) {
            ctx.report.updatedBudgets += 1;
        }
    }
    await applyPayrollTombstone("budget_item", "budget", ctx, localBudgetById);
}

function categoryKey(item: any): string {
    return `${String(item && item.parentName ? item.parentName : "")}\u0001${String(item && item.name ? item.name : "")}`;
}

function isMobilePlatform(platform: any): boolean {
    const value = String(platform || "").toLowerCase();
    return value === "ios" || value === "android" || value === "mobile";
}

async function mergeCategories(ctx: MergeContext) {
    const renames: Array<{ parent: string | null; oldName: string; newName: string }> = [];
    const localByID = new Map<string, any>();
    const localByKey = new Map<string, any>();
    for (const row of ctx.local.categories || []) {
        if (row.syncID) {
            localByID.set(String(row.syncID), row);
        }
        const key = categoryKey(row);
        if (!localByKey.has(key)) {
            localByKey.set(key, row);
        }
    }
    const baseByID = new Map<string, any>();
    for (const row of (ctx.base && ctx.base.categories) || []) {
        if (row.syncID) {
            baseByID.set(String(row.syncID), row);
        }
    }
    const merged: any[] = [];
    const mergedKeys = new Set<string>();
    for (const remote of ctx.remote.categories || []) {
        const syncID = String(remote.syncID || "");
        if (!syncID) {
            continue;
        }
        if (rememberDeletedRemote(ctx, "category", remote, syncID)) {
            continue;
        }
        forgetSupersededTombstone(ctx, "category", syncID, remote.updatedAt);
        let local = localByID.get(syncID);
        if (!local) {
            const key = categoryKey(remote);
            if (mergedKeys.has(key)) {
                continue;
            }
            local = localByKey.get(key);
        }
        if (local && mergedKeys.has(categoryKey(local))) {
            continue;
        }
        const remoteStone = remoteTombstoneFor(ctx, "category", syncID);
        if (remoteStone) {
            if (local && (baseHasTombstone(ctx, "category", syncID) || timeOf(local.updatedAt) > timeOf(remoteStone.deletedAt))) {
                if (!baseHasTombstone(ctx, "category", syncID)) {
                    conflict(ctx, "category", syncID, "deleted", "分类删除", "保留本机修改", "删除");
                    forgetSupersededTombstone(ctx, "category", syncID, local.updatedAt);
                }
                mergedKeys.add(categoryKey(local));
                merged.push(local);
            } else {
                rememberPersistedTombstone(ctx, "category", syncID, remoteStone.deletedAt);
            }
            continue;
        }
        const localStone = localTombstoneFor(ctx, "category", syncID);
        if (localStone && timeOf(localStone.deletedAt) >= timeOf(remote.updatedAt)) {
            continue;
        }
        if (!local) {
            mergedKeys.add(categoryKey(remote));
            merged.push(remote);
            ctx.report.insertedCategories += 1;
            continue;
        }
        const item = { ...local };
        const oldName = String(local.name || "");
        const baseCategory = baseByID.get(syncID);
        const remoteIsMobile = isMobilePlatform(ctx.remote.platform || remote.originPlatform);
        item.name = mergeField(ctx, "category", syncID, "name", "分类名称", oldName, String(remote.name || ""), baseCategory ? baseCategory.name : undefined);
        if (remoteIsMobile) {
            item.parentName = remote.parentName || null;
        } else {
            item.parentName = mergeField(ctx, "category", syncID, "parentName", "父分类", local.parentName || "", remote.parentName || "", baseCategory ? baseCategory.parentName : undefined) || null;
        }
        if (oldName !== item.name) {
            renames.push({ parent: local.parentName || null, oldName, newName: item.name });
        }
        // A：图标 / 颜色 / 排序只是两端的展示默认值不同，不报冲突（规则见 mergeCategoryMetaField）。
        item.icon = mergeCategoryMetaField(syncID, String(local.icon || ""), String(remote.icon || ""), baseCategory ? String(baseCategory.icon || "") : undefined, isBlankValue);
        item.colorHex = mergeCategoryMetaField(syncID, String(local.colorHex || ""), String(remote.colorHex || ""), baseCategory ? String(baseCategory.colorHex || "") : undefined, isBlankValue);
        item.order = mergeCategoryMetaField(syncID, Number(local.order) || 0, Number(remote.order) || 0, baseCategory ? Number(baseCategory.order) : undefined, isBlankOrder);
        item.isArchived = remoteIsMobile ? !!remote.isArchived : mergeField(ctx, "category", syncID, "isArchived", "归档", !!local.isArchived, !!remote.isArchived, baseCategory ? !!baseCategory.isArchived : undefined);
        // isSystem 由两端各自判断：iOS 把种子分类全部标成系统分类，桌面按自己的元数据决定，
        // 因此已有分类始终保留本机取值，既不跟随远端也不报冲突（新插入分类仍沿用远端值）。
        item.isSystem = !!local.isSystem;
        const changed = item.name !== local.name || (item.parentName || "") !== (local.parentName || "") || item.icon !== local.icon || item.colorHex !== local.colorHex || Number(item.order) !== Number(local.order) || !!item.isArchived !== !!local.isArchived;
        item.updatedAt = maxIso(local.updatedAt, remote.updatedAt);
        item.originPlatform = local.originPlatform || remote.originPlatform || "desktop";
        mergedKeys.add(categoryKey(item));
        merged.push(item);
        if (changed) {
            ctx.report.updatedCategories += 1;
        }
    }
    for (const local of localByID.values()) {
        if (merged.some((item) => String(item.syncID) === String(local.syncID))) {
            continue;
        }
        if (mergedKeys.has(categoryKey(local))) {
            continue;
        }
        const stone = remoteTombstoneFor(ctx, "category", String(local.syncID));
        if (stone && !baseHasTombstone(ctx, "category", String(local.syncID))) {
            if (timeOf(local.updatedAt) > timeOf(stone.deletedAt)) {
                conflict(ctx, "category", String(local.syncID), "deleted", "分类删除", "保留本机修改", "删除");
                forgetSupersededTombstone(ctx, "category", String(local.syncID), local.updatedAt);
            } else {
                rememberPersistedTombstone(ctx, "category", String(local.syncID), stone.deletedAt);
                continue;
            }
        }
        mergedKeys.add(categoryKey(local));
        merged.push(local);
    }
    for (const rename of renames) {
        if (rename.parent === null) {
            for (const item of merged) {
                if (String(item.parentName || "") === rename.oldName) {
                    item.parentName = rename.newName;
                }
            }
        }
    }
    for (const rename of renames) {
        if (rename.parent) {
            await run("UPDATE record SET subCategory = ?, updatedAt = ?, syncId = syncId + 1 WHERE category = ? AND subCategory = ?", [rename.newName, Date.now(), rename.parent, rename.oldName]);
        } else {
            await run("UPDATE record SET category = ?, updatedAt = ?, syncId = syncId + 1 WHERE category = ?", [rename.newName, Date.now(), rename.oldName]);
            await run("UPDATE budget_item SET name = ?, updatedAt = ?, syncId = syncId + 1 WHERE name = ?", [rename.newName, Date.now(), rename.oldName]);
        }
    }
    merged.sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0) || String(left.name).localeCompare(String(right.name)));
    if (!dryRun) {
        writeCategoryTree(merged);
        saveCategoryMetaFromList(merged);
    }
}

function writeCategoryTree(categories: any[]) {
    const children = new Map<string, any[]>();
    for (const item of categories) {
        const parent = item.parentName ? String(item.parentName) : "";
        if (!children.has(parent)) {
            children.set(parent, []);
        }
        const bucket = children.get(parent);
        if (bucket) {
            bucket.push(item);
        }
    }
    const build = (parent: string): any[] => {
        const list = children.get(parent) || [];
        list.sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0));
        return list.map((item) => {
            const node: any = { label: item.name, value: item.name };
            const sub = build(String(item.name));
            if (sub.length > 0) {
                node.children = sub;
            }
            return node;
        });
    };
    const tree = build("");
    const temp = `${customCategoryPath}.part`;
    fs.writeFileSync(temp, JSON.stringify({ category: { custom: tree } }, null, 2), "utf8");
    fs.renameSync(temp, customCategoryPath);
}

function mergeSettings(ctx: MergeContext) {
    if (ctx.remote.budgetSettings) {
        const local = ctx.local.budgetSettings || { cycleEnabled: false, startDay: 26, endDay: 25, incomeMode: "current" };
        const base = ctx.base && ctx.base.budgetSettings;
        const cycleEnabled = mergeField(ctx, "setting", "budget", "cycleEnabled", "预算周期", local.cycleEnabled, ctx.remote.budgetSettings.cycleEnabled, base ? base.cycleEnabled : undefined);
        const startDay = mergeField(ctx, "setting", "budget", "startDay", "预算开始日", local.startDay, ctx.remote.budgetSettings.startDay, base ? base.startDay : undefined, isBlankZero);
        const endDay = mergeField(ctx, "setting", "budget", "endDay", "预算结束日", local.endDay, ctx.remote.budgetSettings.endDay, base ? base.endDay : undefined, isBlankZero);
        const incomeMode = mergeField(ctx, "setting", "budget", "incomeMode", "收入口径", local.incomeMode, ctx.remote.budgetSettings.incomeMode, base ? base.incomeMode : undefined);
        const merged = { cycleEnabled, startDay, endDay, incomeMode };
        return JSON.stringify(merged) === JSON.stringify(local) ? null : merged;
    }
    return null;
}

async function mergeOverviewSettings(ctx: MergeContext, preview: boolean) {
    const remote = ctx.remote.payrollSettings;
    if (!remote || typeof remote.includePayroll !== "boolean") {
        return;
    }
    const local = await fetchOverviewSettings();
    const base = ctx.base && ctx.base.payrollSettings;
    const baseValue = base && typeof base.includePayroll === "boolean" ? base.includePayroll : undefined;
    let includePayroll: boolean;
    if (baseValue === undefined) {
        includePayroll = remote.includePayroll;
    } else if (local.includePayroll === baseValue) {
        includePayroll = remote.includePayroll;
    } else if (remote.includePayroll === baseValue) {
        includePayroll = local.includePayroll;
    } else {
        includePayroll = local.includePayroll;
    }
    if (!preview && includePayroll !== local.includePayroll) {
        await saveOverviewSettings({ includePayroll });
    }
}

function safeDeviceID(deviceID: string): string {
    const value = String(deviceID || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
    return value || "unknown";
}

function baseFile(deviceID: string): string {
    return path.join(userDataPath, `sync-base-v2-${safeDeviceID(deviceID)}.json`);
}

function readTextFile(file: string): string | null {
    try {
        return fs.readFileSync(file, "utf8");
    } catch (error) {
        return null;
    }
}

function restoreTextFile(file: string, value: string | null) {
    try {
        if (value === null) {
            fs.unlinkSync(file);
        } else {
            const temp = `${file}.restore`;
            fs.writeFileSync(temp, value, "utf8");
            fs.renameSync(temp, file);
        }
    } catch (error) {
        // best-effort restore
    }
}

function readBase(deviceID: string): SyncV2Payload | null {
    try {
        return JSON.parse(fs.readFileSync(baseFile(deviceID), "utf8")) as SyncV2Payload;
    } catch (error) {
        return null;
    }
}

function writeBase(deviceID: string, payload: SyncV2Payload) {
    const file = baseFile(deviceID);
    const temp = `${file}.part`;
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(temp, file);
}

function emptyPayload(): SyncV2Payload {
    return {
        schemaVersion: 2,
        deviceID: "",
        platform: "desktop",
        createdAt: new Date().toISOString(),
        device: "Mac",
        hardware: { identifier: "Mac", name: "Mac" },
        records: [],
        categories: [],
        customBanks: [],
        deposits: [],
        salaries: [],
        bonuses: [],
        budgets: [],
        tombstones: [],
    };
}

async function clearV2Data(): Promise<void> {
    await run("DELETE FROM record");
    await run("DELETE FROM salary_record");
    await run("DELETE FROM annual_bonus");
    await run("DELETE FROM budget_item");
    await run("DELETE FROM deposit_record");
    await run("DELETE FROM deposit_bank");
    await run("DELETE FROM app_setting WHERE key IN ('budget','payroll','overview')");
    clearOverviewSettingsCache();
    try {
        fs.unlinkSync(customCategoryPath);
    } catch (error) {
        // no category file
    }
    try {
        fs.unlinkSync(SYNC_TOMBSTONE_FILE);
    } catch (error) {
        // no tombstone file
    }
}

function normalizeSyncIds(payload: SyncV2Payload) {
    const lists: any[][] = [
        payload.records || [],
        payload.categories || [],
        payload.customBanks || [],
        payload.deposits || [],
        payload.salaries || [],
        payload.bonuses || [],
        payload.budgets || [],
        payload.tombstones || [],
    ];
    for (const list of lists) {
        for (const item of list) {
            if (item && item.syncID) {
                item.syncID = String(item.syncID).toUpperCase();
            }
        }
    }
}

// 旧版本用"字段哈希"给记录派生 syncID，同一天两笔完全相同的消费会得到同一个 ID。
// 直接中止会让整份快照都合不进来，这里按出现顺序重新分配稳定后缀 ID（同一个文件重复合并结果不变）。
function disambiguateDuplicateIds(remote: SyncV2Payload): string[] {
    const warnings: string[] = [];
    const groups: Array<[string, any[]]> = [
        ["record", remote.records || []],
        ["category", remote.categories || []],
        ["bank", remote.customBanks || []],
        ["deposit", remote.deposits || []],
        ["salary", remote.salaries || []],
        ["bonus", remote.bonuses || []],
        ["budget", remote.budgets || []],
    ];
    for (const [type, items] of groups) {
        const seen = new Map<string, number>();
        for (const item of items) {
            const id = item && item.syncID ? String(item.syncID) : "";
            if (!id) {
                continue;
            }
            const count = (seen.get(id) || 0) + 1;
            seen.set(id, count);
            if (count > 1) {
                const next = stableUuid(`${type}|duplicate|${count}|${id}`);
                item.syncID = next;
                warnings.push(`${type}: 快照里 syncID ${id} 出现第 ${count} 次，已重新分配为 ${next}`);
            }
        }
    }
    return warnings;
}

// 稳定 ID 的版本位为 5；随机生成的（新记录）是 4。
function isStableUuid(id: string): boolean {
    return String(id || "").trim().charAt(14).toUpperCase() === "5";
}

function legacyRecordKey(input: {
    date: string | number | Date;
    amount: number;
    typeRaw: string;
    category: string;
    subCategory: string;
    remark: string;
    countInBudget: boolean;
}): string {
    const time = new Date(input.date as any).getTime();
    return [
        Number.isFinite(time) ? Math.round(time / 1000) : 0,
        Math.round((Number(input.amount) || 0) * 100) / 100,
        input.typeRaw,
        input.category,
        input.subCategory,
        input.remark,
        input.countInBudget ? 1 : 0,
    ].join("|");
}

// 只针对"旧版按字段派生 ID"的记录：如果快照里这条 ID 本地没有，或同一条 ID 在快照里出现了多次，
// 就按内容去找一条还没被占用的本地旧记录配对，避免合并时多插入一笔（新记录用随机 UUID，不会走到这里）。
function pairLegacyRecords(ctx: MergeContext) {
    const remote = ctx.remote.records || [];
    const local = ctx.local.records || [];
    if (remote.length === 0 || local.length === 0) {
        return;
    }
    const normalize = (value: any) => String(value || "").toUpperCase();
    const localIds = new Set(local.map((item) => normalize(item.syncID)).filter(Boolean));
    const remoteIds = new Set(remote.map((item) => normalize(item.syncID)).filter(Boolean));
    for (const stone of ctx.remoteTombstones.values()) {
        if (String(stone.type || "").toLowerCase() === "record") {
            remoteIds.add(normalize(stone.syncID));
        }
    }
    const claimed = new Set<string>();
    const occurrence = new Map<string, number>();
    const candidates = new Map<string, string[]>();
    for (const item of local) {
        const id = normalize(item.syncID);
        if (!id || !isStableUuid(id)) {
            continue;
        }
        const key = legacyRecordKey({
            date: item.date,
            amount: Number(item.amount) || 0,
            typeRaw: item.typeRaw === "income" ? "income" : "expense",
            category: String(item.category || ""),
            subCategory: String(item.subCategory || ""),
            remark: String(item.remark || ""),
            countInBudget: item.countInBudget !== false,
        });
        const list = candidates.get(key) || [];
        list.push(id);
        candidates.set(key, list);
    }
    for (const item of remote) {
        const id = normalize(item.syncID);
        if (!id) {
            continue;
        }
        const count = (occurrence.get(id) || 0) + 1;
        occurrence.set(id, count);
        if (item.deletedAt) {
            continue;
        }
        // 第一次出现且本地有同 ID：正常按 ID 匹配，并占住这条本地记录
        if (localIds.has(id) && !claimed.has(id)) {
            claimed.add(id);
            continue;
        }
        // 其余情况只处理"旧版稳定 ID"（v5）：同一 ID 的重复出现，或本地没有的旧 ID（手机端已修复过的加盐 ID），
        // 都按内容找一条未被占用的本地旧记录配对；新记录是随机 UUID（v4），不会走这里。
        if (!isStableUuid(id)) {
            continue;
        }
        const key = legacyRecordKey({
            date: item.date,
            amount: Number(item.amount) || 0,
            typeRaw: item.typeRaw === "income" ? "income" : "expense",
            category: String(item.category || ""),
            subCategory: String(item.subCategory || ""),
            remark: String(item.remark || ""),
            countInBudget: item.countInBudget !== false,
        });
        const list = candidates.get(key);
        if (!list || list.length === 0) {
            continue;
        }
        while (list.length > 0) {
            const localId = list.shift() as string;
            if (!claimed.has(localId) && !remoteIds.has(localId)) {
                claimed.add(localId);
                item.syncID = localId;
                ctx.report.warnings.push(`record: 快照项 ${id} 与本地 ${localId} 内容相同，按同一条合并`);
                break;
            }
        }
    }
}

async function mergeV2PayloadInternal(remote: SyncV2Payload, replace = false, preview = false, resolutions?: ConflictResolutionInput): Promise<SyncMergeReport> {
    if (!remote || Number(remote.schemaVersion) < 2 || !remote.deviceID) {
        throw new Error("不是可合并的 v2 快照");
    }
    const previousDryRun = dryRun;
    normalizeSyncIds(remote);
    const local = replace ? emptyPayload() : await exportV2Payload({ persistCategoryMeta: false });
    const base = replace ? null : readBase(String(remote.deviceID));
    if (base) {
        normalizeSyncIds(base);
    }
    const persistedTombstones = replace ? new Map<string, SyncTombstoneDTO>() : tombstoneMap(readPersistedTombstones());
    const localTombstones = tombstoneMap(local.tombstones);
    for (const [key, stone] of persistedTombstones) {
        const old = localTombstones.get(key);
        if (!old || timeOf(stone.deletedAt) > timeOf(old.deletedAt)) {
            localTombstones.set(key, stone);
        }
    }
    const report: SyncMergeReport = {
        sourceDevice: remote.device || String(remote.deviceID),
        sourcePlatform: remote.platform || "ios",
        insertedRecords: 0,
        updatedRecords: 0,
        deletedRecords: 0,
        insertedCategories: 0,
        updatedCategories: 0,
        insertedBanks: 0,
        updatedBanks: 0,
        insertedDeposits: 0,
        updatedDeposits: 0,
        insertedPayroll: 0,
        updatedPayroll: 0,
        insertedBudgets: 0,
        updatedBudgets: 0,
        conflicts: [],
        warnings: [],
    };
    const ctx: MergeContext = {
        local,
        remote,
        base,
        localTombstones,
        remoteTombstones: tombstoneMap(remote.tombstones || []),
        persistedTombstones,
        localKnown: new Set<string>(),
        report,
    };
    buildLocalKnown(ctx);
    if (!replace) {
        pairLegacyRecords(ctx);
    }
    ctx.report.warnings.push(...disambiguateDuplicateIds(remote));
    if (ctx.report.warnings.length > 0) {
        logInfo("v2 merge adjusted ids: " + ctx.report.warnings.join("; "));
    }
    const categoryFile = customCategoryPath;
    const categoryMetaFile = path.join(userDataPath, "category-sync-meta.json");
    const categoryBackup = readTextFile(categoryFile);
    const categoryMetaBackup = readTextFile(categoryMetaFile);
    const tombstoneBackup = readTextFile(SYNC_TOMBSTONE_FILE);

    if (!preview) {
        await new Promise<void>((resolve, reject) => {
            getDb().run("BEGIN IMMEDIATE", (error: Error | null) => {
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            });
        });
    }
    if (preview) {
        dryRun = true;
    }
    try {
        if (replace && !preview) {
            await clearV2Data();
        }
        await mergeRecords(ctx);
        await mergeBanks(ctx);
        await mergeDeposits(ctx);
        await mergePayroll(ctx);
        await mergeCategories(ctx);
        persistUnknownRemoteTombstones(ctx);
        if (!preview) {
            writePersistedTombstones(Array.from(ctx.persistedTombstones.values()));
        }
        const budget = mergeSettings(ctx);
        if (budget) {
            await run(
                "INSERT INTO app_setting (key, value, updatedAt, originPlatform, syncId) VALUES ('budget', ?, ?, 'desktop', 0) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt, syncId = syncId + 1",
                [JSON.stringify(budget), Date.now()]
            );
        }
        await mergeOverviewSettings(ctx, preview);
        if (ctx.remote.payrollSettings && ctx.remote.payrollSettings.salaryTaxMonthMode !== undefined) {
            const localPayroll = ctx.local.payrollSettings || { salaryTaxMonthMode: "current" };
            const localMode = localPayroll.salaryTaxMonthMode || "current";
            const basePayroll = ctx.base && ctx.base.payrollSettings;
            const mode = mergeField(ctx, "setting", "payroll", "salaryTaxMonthMode", "工资归属月", localMode, ctx.remote.payrollSettings.salaryTaxMonthMode, basePayroll ? basePayroll.salaryTaxMonthMode : undefined);
            if (mode !== localMode) {
                await run(
                    "INSERT INTO app_setting (key, value, updatedAt, originPlatform, syncId) VALUES ('payroll', ?, ?, 'desktop', 0) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt, syncId = syncId + 1",
                    [JSON.stringify({ salaryTaxMonthMode: mode }), Date.now()]
                );
            }
        }
        if (!preview && resolutions && resolutions.conflicts.length > 0) {
            // 预览后数据可能变化；出现新冲突时先回滚，避免用户没选过的字段被静默保留。
            const unresolved = report.conflicts.filter((item) => !(item.id in (resolutions.choices || {})));
            if (unresolved.length > 0) {
                throw new Error("合并冲突已变化，请重新预览后再确认");
            }
            // 用户选择与无冲突字段应在同一事务内落库，避免中途失败留下半合并状态。
            await applyV2ConflictResolutions(resolutions.conflicts, resolutions.choices || {});
        }
        if (!preview) {
            await run("COMMIT");
        }
    } catch (error) {
        if (!preview) {
            await new Promise<void>((resolve) => {
                getDb().run("ROLLBACK", () => resolve());
            });
            restoreTextFile(categoryFile, categoryBackup);
            restoreTextFile(categoryMetaFile, categoryMetaBackup);
            restoreTextFile(SYNC_TOMBSTONE_FILE, tombstoneBackup);
            clearOverviewSettingsCache();
        }
        throw error;
    } finally {
        dryRun = previousDryRun;
    }
    if (!preview) {
        writeBase(String(remote.deviceID), remote);
    }
    return report;
}

interface CategoryMetaItem {
    syncID?: string;
    updatedAt?: number;
    originPlatform?: string;
    icon?: string;
    colorHex?: string;
    order?: number;
    isArchived?: boolean;
    isSystem?: boolean;
}

interface CategoryTreeNode {
    label?: string;
    value?: string;
    children?: CategoryTreeNode[];
}

function readCategoryMetaFile(): { [key: string]: CategoryMetaItem } {
    try {
        const value = JSON.parse(fs.readFileSync(path.join(userDataPath, "category-sync-meta.json"), "utf8"));
        return value && typeof value === "object" ? value : {};
    } catch (error) {
        return {};
    }
}

function writeCategoryMetaFile(meta: { [key: string]: CategoryMetaItem }) {
    const file = path.join(userDataPath, "category-sync-meta.json");
    const temp = `${file}.part`;
    fs.writeFileSync(temp, JSON.stringify(meta, null, 2), "utf8");
    fs.renameSync(temp, file);
}

function readCategoryTreeFile(): CategoryTreeNode[] {
    try {
        const value = JSON.parse(fs.readFileSync(customCategoryPath, "utf8"));
        if (Array.isArray(value)) {
            return value;
        }
        const custom = value && value.category ? value.category.custom : null;
        if (Array.isArray(custom)) {
            return custom;
        }
        return value && Array.isArray(value.default) ? value.default : [];
    } catch (error) {
        return [];
    }
}

function writeCategoryTreeFile(tree: CategoryTreeNode[]) {
    const temp = `${customCategoryPath}.part`;
    fs.writeFileSync(temp, JSON.stringify({ category: { custom: tree } }, null, 2), "utf8");
    fs.renameSync(temp, customCategoryPath);
}

function categoryNodeName(node: CategoryTreeNode): string {
    return String(node.label || node.value || "");
}

function findCategoryNode(nodes: CategoryTreeNode[], parent: string, name: string): CategoryTreeNode | null {
    if (!parent) {
        return nodes.find((node) => categoryNodeName(node) === name) || null;
    }
    const parentNode = findParentNode(nodes, parent);
    if (!parentNode || !parentNode.children) {
        return null;
    }
    return parentNode.children.find((node) => categoryNodeName(node) === name) || null;
}

function findParentNode(nodes: CategoryTreeNode[], name: string): CategoryTreeNode | null {
    if (!name) {
        return null;
    }
    for (const node of nodes) {
        if (categoryNodeName(node) === name) {
            return node;
        }
        if (node.children) {
            const found = findParentNode(node.children, name);
            if (found) {
                return found;
            }
        }
    }
    return null;
}

function moveCategoryNode(tree: CategoryTreeNode[], fromParent: string, name: string, toParent: string): boolean {
    let source: CategoryTreeNode[] = tree;
    if (fromParent) {
        const parent = findParentNode(tree, fromParent);
        if (!parent || !parent.children) {
            return false;
        }
        source = parent.children;
    }
    const index = source.findIndex((node) => categoryNodeName(node) === name);
    if (index < 0) {
        return false;
    }
    const node = source.splice(index, 1)[0];
    if (!toParent) {
        tree.push(node);
        return true;
    }
    const target = findParentNode(tree, toParent);
    if (!target) {
        source.splice(index, 0, node);
        return false;
    }
    if (!target.children) {
        target.children = [];
    }
    target.children.push(node);
    return true;
}

function removeCategoryNode(tree: CategoryTreeNode[], parent: string, name: string): boolean {
    let source: CategoryTreeNode[] = tree;
    if (parent) {
        const parentNode = findParentNode(tree, parent);
        if (!parentNode || !parentNode.children) {
            return false;
        }
        source = parentNode.children;
    }
    const index = source.findIndex((node) => categoryNodeName(node) === name);
    if (index < 0) {
        return false;
    }
    source.splice(index, 1);
    return true;
}

async function applyCategoryConflict(conflict: SyncConflict, remote: any): Promise<boolean> {
    const meta = readCategoryMetaFile();
    const keys = Object.keys(meta);
    const key = keys.find((entry) => meta[entry] && String(meta[entry].syncID) === String(conflict.syncID));
    if (!key) {
        return false;
    }
    const info = meta[key];
    const parts = key.split("\u0001");
    const parent = parts.length > 1 ? parts[0] : "";
    const name = parts.length > 1 ? parts.slice(1).join("\u0001") : parts[0];
    const tree = readCategoryTreeFile();
    const field = conflict.field;
    if (field === "deleted") {
        if (!removeCategoryNode(tree, parent, name)) {
            return false;
        }
        delete meta[key];
        writeCategoryMetaFile(meta);
        writeCategoryTreeFile(tree);
        const deletedAt = new Date().toISOString();
        const tombstones = readPersistedTombstones();
        const old = tombstones.find((item) => item.type === "category" && String(item.syncID) === String(conflict.syncID));
        if (!old || timeOf(old.deletedAt) < timeOf(deletedAt)) {
            if (old) {
                old.deletedAt = deletedAt;
            } else {
                tombstones.push({ type: "category", syncID: conflict.syncID, deletedAt });
            }
            writePersistedTombstones(tombstones);
        }
        return true;
    }
    if (field === "name") {
        const newName = String(remote || "").trim();
        if (!newName) {
            return false;
        }
        const node = findCategoryNode(tree, parent, name);
        if (!node) {
            return false;
        }
        node.label = newName;
        node.value = newName;
        delete meta[key];
        const nextKey = `${parent}\u0001${newName}`;
        meta[nextKey] = { ...info, updatedAt: Date.now() };
        for (const entry of Object.keys(meta)) {
            if (parent === "" && entry.indexOf(`${name}\u0001`) === 0) {
                const child = entry.slice(name.length + 1);
                meta[`${newName}\u0001${child}`] = meta[entry];
                delete meta[entry];
            }
        }
        if (parent) {
            await run("UPDATE record SET subCategory = ?, updatedAt = ?, syncId = syncId + 1 WHERE category = ? AND subCategory = ?", [newName, Date.now(), parent, name]);
        } else {
            await run("UPDATE record SET category = ?, updatedAt = ?, syncId = syncId + 1 WHERE category = ?", [newName, Date.now(), name]);
            await run("UPDATE budget_item SET name = ?, updatedAt = ?, syncId = syncId + 1 WHERE name = ?", [newName, Date.now(), name]);
        }
    } else if (field === "parentName") {
        const nextParent = String(remote || "").trim();
        if (!moveCategoryNode(tree, parent, name, nextParent)) {
            return false;
        }
        delete meta[key];
        meta[`${nextParent}\u0001${name}`] = { ...info, updatedAt: Date.now() };
        if (parent) {
            await run("UPDATE record SET category = ?, updatedAt = ?, syncId = syncId + 1 WHERE category = ? AND subCategory = ?", [nextParent, Date.now(), parent, name]);
        }
    } else {
        if (field === "icon") {
            info.icon = String(remote || "");
        } else if (field === "colorHex") {
            info.colorHex = String(remote || "");
        } else if (field === "order") {
            info.order = Number(remote) || 0;
        } else if (field === "isArchived") {
            info.isArchived = remote === true;
        } else if (field === "isSystem") {
            info.isSystem = remote === true;
        } else {
            return false;
        }
        info.updatedAt = Date.now();
        meta[key] = info;
    }
    writeCategoryMetaFile(meta);
    writeCategoryTreeFile(tree);
    return true;
}

/**
 * 应用合并页面的冲突选择。true 表示使用远端值，false 保持本机。
 * 非冲突字段已在 mergeV2Payload 中应用；这里只处理用户明确选择的冲突字段。
 */
export async function applyV2ConflictResolutions(conflicts: SyncConflict[], choices: { [key: string]: boolean }): Promise<number> {
    let applied = 0;
    const now = Date.now();
    for (const item of conflicts || []) {
        if (choices[item.id] !== true) {
            continue;
        }
        const syncID = String(item.syncID || "");
        if (!syncID) {
            continue;
        }
        const field = item.field;
        const remote = item.remote;
        if (item.entityType === "record") {
            const rows = await queryAll("SELECT id FROM record WHERE syncUuid = ? LIMIT 1", [syncID]);
            if (rows.length === 0) {
                continue;
            }
            if (field === "deleted") {
                await run("UPDATE record SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?", [now, now, rows[0].id]);
            } else {
                const map: { [key: string]: string } = {
                    date: "date", amount: "amount", typeRaw: "type", category: "category",
                    subCategory: "subCategory", remark: "remark", countInBudget: "countInBudget",
                };
                const column = map[field];
                if (!column) {
                    continue;
                }
                let value: any = remote;
                if (field === "date") {
                    value = Date.parse(String(remote));
                } else if (field === "typeRaw") {
                    value = remote === "income" ? "收入" : "支出";
                } else if (field === "countInBudget") {
                    value = remote ? 1 : 0;
                }
                await run(`UPDATE record SET ${column} = ?, updatedAt = ?, syncId = syncId + 1 WHERE id = ?`, [value, now, rows[0].id]);
            }
            applied += 1;
            continue;
        }
        if (item.entityType === "category") {
            if (await applyCategoryConflict(item, remote)) {
                applied += 1;
            }
            continue;
        }
        if (item.entityType === "setting") {
            if (item.syncID === "budget" || item.syncID === "payroll") {
                const key = item.syncID;
                const rows = await queryAll("SELECT value FROM app_setting WHERE key = ? LIMIT 1", [key]);
                let value: any = {};
                try {
                    value = rows.length > 0 ? JSON.parse(String(rows[0].value || "{}")) : {};
                } catch (error) {
                    value = {};
                }
                value[field] = remote;
                await run(
                    "INSERT INTO app_setting (key, value, updatedAt, originPlatform) VALUES (?, ?, ?, 'desktop') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt",
                    [key, JSON.stringify(value), now]
                );
                applied += 1;
            }
            continue;
        }
        if (item.entityType === "bank") {
            if (field === "deleted") {
                await run("UPDATE deposit_bank SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?", [now, now, syncID]);
            } else {
                const map: { [key: string]: string } = { name: "name", icon: "icon", colorHex: "colorHex", order: "sortOrder" };
                const column = map[field];
                if (column) {
                    await run(`UPDATE deposit_bank SET ${column} = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?`, [remote, now, syncID]);
                }
            }
            applied += 1;
            continue;
        }
        if (item.entityType === "deposit") {
            if (field === "deleted") {
                await run("UPDATE deposit_record SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?", [now, now, syncID]);
            } else if (field === "bankName") {
                const bank = await bankTargetForName(String(remote || ""));
                await run(
                    "UPDATE deposit_record SET bankId = ?, bankKey = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?",
                    [bank.bankId, bank.bankKey, now, syncID]
                );
            } else {
                const map: { [key: string]: string } = { amount: "amount", startDate: "startDate", years: "years", rate: "rate", interest: "interest", order: "sortOrder" };
                const column = map[field];
                if (column) {
                    let value: any = remote;
                    if (field === "startDate") {
                        value = Date.parse(String(remote));
                    }
                    await run(`UPDATE deposit_record SET ${column} = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?`, [value, now, syncID]);
                }
            }
            applied += 1;
            continue;
        }
        if (item.entityType === "salary") {
            const map: { [key: string]: string } = { date: "date", baseSalary: "baseSalary", overtimePay: "overtimePay", oneTimeBonus: "oneTimeBonus", socialInsurance: "socialInsurance", tax: "tax", taxRate: "taxRate" };
            const column = map[field];
            if (field === "deleted") {
                await run("UPDATE salary_record SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?", [now, now, syncID]);
                applied += 1;
            } else if (column) {
                const value = field === "date" ? Date.parse(String(remote)) : remote;
                await run(`UPDATE salary_record SET ${column} = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?`, [value, now, syncID]);
                applied += 1;
            }
            continue;
        }
        if (item.entityType === "bonus") {
            const map: { [key: string]: string } = { date: "date", bonus: "bonus", tax: "tax", taxRate: "taxRate" };
            const column = map[field];
            if (field === "deleted") {
                await run("UPDATE annual_bonus SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?", [now, now, syncID]);
                applied += 1;
            } else if (column) {
                const value = field === "date" ? Date.parse(String(remote)) : remote;
                await run(`UPDATE annual_bonus SET ${column} = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?`, [value, now, syncID]);
                applied += 1;
            }
            continue;
        }
        if (item.entityType === "budget") {
            const map: { [key: string]: string } = { name: "name", amount: "amount" };
            const column = map[field];
            if (field === "deleted") {
                await run("UPDATE budget_item SET isDeleted = 1, deletedAt = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?", [now, now, syncID]);
                applied += 1;
            } else if (column) {
                await run(`UPDATE budget_item SET ${column} = ?, updatedAt = ?, syncId = syncId + 1 WHERE syncUuid = ?`, [remote, now, syncID]);
                applied += 1;
            }
        }
    }
    return applied;
}

export async function mergeV2Payload(remote: SyncV2Payload, replace = false, preview = false): Promise<SyncMergeReport> {
    return withMergeLock(() => mergeV2PayloadInternal(remote, replace, preview));
}

export async function mergeV2PayloadWithConflicts(
    remote: SyncV2Payload,
    conflicts: SyncConflict[],
    choices: { [key: string]: boolean }
): Promise<SyncMergeReport> {
    return withMergeLock(() => mergeV2PayloadInternal(remote, false, false, {
        conflicts: conflicts || [],
        choices: choices || {},
    }));
}

export async function overwriteV2Payload(remote: SyncV2Payload): Promise<SyncMergeReport> {
    return mergeV2Payload(remote, true);
}

export async function previewV2Payload(remote: SyncV2Payload): Promise<SyncMergeReport> {
    return mergeV2Payload(remote, false, true);
}
