import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { execSync } from "child_process";
import { getDb, userDataPath, customCategoryPath, stampMissingSyncIdentity } from "@/db/Database";
import { stableBankId, stableBonusId, stableBudgetId, stableCategoryId, stableDepositId, stableRecordId, stableSalaryId } from "./StableUUID";
import { presetByIcon } from "@/configs/BankPresets";
import { categoryColor, categoryIconChar } from "@/configs/CategoryPalette";
import { CategoryMetaEntry, categoryMetaKey } from "@/models/CategoryMeta";

export interface SyncTombstoneDTO {
    type: string;
    syncID: string;
    deletedAt: string;
}

export interface SyncRecordDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    date: string;
    amount: number;
    typeRaw: "expense" | "income";
    category: string;
    subCategory: string;
    remark: string;
    countInBudget: boolean;
}

export interface SyncCategoryDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    name: string;
    icon: string;
    colorHex: string;
    order: number;
    parentName: string | null;
    isArchived: boolean;
    isSystem: boolean;
}

export interface SyncBankDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    name: string;
    icon: string;
    colorHex: string;
    order: number;
}

export interface SyncDepositDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    bankName: string;
    bankSyncID?: string;
    amount: number;
    startDate: string;
    years: number;
    rate: number;
    interest: number;
    order: number;
}

export interface SyncSalaryDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    date: string;
    baseSalary: number;
    overtimePay: number;
    oneTimeBonus: number;
    socialInsurance: number;
    tax: number;
    taxRate: number;
    taxManual?: boolean;
}

export interface SyncBonusDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    date: string;
    bonus: number;
    tax: number;
    taxRate: number;
}

export interface SyncBudgetDTO {
    syncID: string;
    updatedAt: string;
    deletedAt: string | null;
    originPlatform: string | null;
    name: string;
    amount: number;
}

export interface SyncBudgetSettingsDTO {
    cycleEnabled: boolean;
    startDay: number;
    endDay: number;
    incomeMode: string;
}

export interface SyncPayrollSettingsDTO {
    salaryTaxMonthMode?: string;
    includePayroll?: boolean;
}

export interface SyncV2Payload {
    schemaVersion: number;
    deviceID: string;
    platform: string;
    createdAt: string;
    device: string;
    hardware: {
        identifier: string;
        name: string;
    };
    records: SyncRecordDTO[];
    categories: SyncCategoryDTO[];
    customBanks: SyncBankDTO[];
    deposits: SyncDepositDTO[];
    salaries: SyncSalaryDTO[];
    bonuses: SyncBonusDTO[];
    budgets: SyncBudgetDTO[];
    budgetSettings?: SyncBudgetSettingsDTO;
    payrollSettings?: SyncPayrollSettingsDTO;
    sceneProfiles?: any[];
    sceneSamples?: { [key: string]: any };
    tombstones: SyncTombstoneDTO[];
}

export interface V2FileResult {
    stateFile: string;
    backupFile: string;
    payload: SyncV2Payload;
}

interface CategoryMeta {
    syncID?: string;
    updatedAt?: number;
    originPlatform?: string;
    icon?: string;
    colorHex?: string;
    order?: number;
    isArchived?: boolean;
    isSystem?: boolean;
}

interface CategoryNode {
    label?: string;
    value?: string;
    children?: CategoryNode[];
}

const CATEGORY_META_FILE = "category-sync-meta.json";
const TOMBSTONE_KEEP_MS = 5 * 365 * 24 * 60 * 60 * 1000;
export const SYNC_TOMBSTONE_FILE = path.join(userDataPath, "sync-tombstones-v2.json");

function pushTombstone(list: SyncTombstoneDTO[], type: string, syncID: string, deletedAt: string, now: number) {
    const time = Date.parse(deletedAt);
    if (isNaN(time) || now - time > TOMBSTONE_KEEP_MS) {
        return;
    }
    const item = { type, syncID, deletedAt: new Date(time).toISOString() };
    const key = tombstoneKey(type, syncID);
    const index = list.findIndex((entry) => tombstoneKey(entry.type, entry.syncID) === key);
    if (index < 0) {
        list.push(item);
    } else if (time > Date.parse(list[index].deletedAt)) {
        list[index] = item;
    }
}

function timeOf(value: string | null | undefined): number {
    const time = Date.parse(String(value || ""));
    return isNaN(time) ? 0 : time;
}

function tombstoneKey(type: string, syncID: string): string {
    return `${String(type || "").toLowerCase()}|${String(syncID || "").toUpperCase()}`;
}

function normalizeTombstones(list: SyncTombstoneDTO[]): SyncTombstoneDTO[] {
    const now = Date.now();
    const result = new Map<string, SyncTombstoneDTO>();
    for (const item of list || []) {
        if (!item || !item.type || !item.syncID) {
            continue;
        }
        const syncID = String(item.syncID).toUpperCase();
        const time = Date.parse(item.deletedAt);
        if (isNaN(time) || now - time > TOMBSTONE_KEEP_MS) {
            continue;
        }
        const key = tombstoneKey(item.type, syncID);
        const old = result.get(key);
        if (!old || time > Date.parse(old.deletedAt)) {
            result.set(key, { type: String(item.type), syncID, deletedAt: new Date(time).toISOString() });
        }
    }
    return Array.from(result.values());
}

export function readPersistedTombstones(): SyncTombstoneDTO[] {
    try {
        const value = JSON.parse(fs.readFileSync(SYNC_TOMBSTONE_FILE, "utf8"));
        return normalizeTombstones(Array.isArray(value) ? value : []);
    } catch (error) {
        return [];
    }
}

export function writePersistedTombstones(list: SyncTombstoneDTO[]): void {
    const items = normalizeTombstones(list);
    if (items.length === 0) {
        try {
            fs.unlinkSync(SYNC_TOMBSTONE_FILE);
        } catch (error) {
            // no tombstone file
        }
        return;
    }
    const temp = `${SYNC_TOMBSTONE_FILE}.part`;
    fs.writeFileSync(temp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(temp, SYNC_TOMBSTONE_FILE);
}
let cachedDeviceId = "";
let cachedDeviceName = "";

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

function queryOne(sql: string, params: any[] = []): Promise<any | undefined> {
    return new Promise((resolve, reject) => {
        getDb().get(sql, params, (error: Error | null, row: any) => {
            if (error) {
                reject(error);
            } else {
                resolve(row);
            }
        });
    });
}

export function syncDeviceId(): string {
    if (cachedDeviceId) {
        return cachedDeviceId;
    }
    const file = path.join(userDataPath, "device-id");
    try {
        const stored = fs.readFileSync(file, "utf8").trim();
        if (stored) {
            cachedDeviceId = stored;
            return stored;
        }
    } catch (error) {
        // first run
    }
    const generated = crypto.randomBytes(16).toString("hex");
    try {
        fs.writeFileSync(file, generated, "utf8");
    } catch (error) {
        // keep in-memory id for this run
    }
    cachedDeviceId = generated;
    return generated;
}

export function syncDeviceName(): string {
    if (cachedDeviceName) {
        return cachedDeviceName;
    }
    if (process.platform === "darwin") {
        try {
            const model = execSync("/usr/sbin/sysctl -n hw.model", { encoding: "utf8" }).trim();
            if (model) {
                cachedDeviceName = model;
                return model;
            }
        } catch (error) {
            // fall through
        }
    }
    cachedDeviceName = "Mac";
    return cachedDeviceName;
}

export function syncHardware(): { identifier: string; name: string } {
    const name = syncDeviceName();
    return { identifier: name, name };
}

function iso(value: number | null | undefined, fallback: number): string {
    const time = Number(value);
    return new Date(Number.isFinite(time) && time > 0 ? time : fallback).toISOString();
}

function nullableIso(value: number | null | undefined): string | null {
    const time = Number(value);
    return time > 0 ? new Date(time).toISOString() : null;
}

function bool(value: any, fallback = false): boolean {
    if (value === undefined || value === null) {
        return fallback;
    }
    return Number(value) !== 0;
}

function categoryMetaPath(): string {
    return path.join(userDataPath, CATEGORY_META_FILE);
}

function readCategoryMeta(): { [key: string]: CategoryMeta } {
    try {
        const parsed = JSON.parse(fs.readFileSync(categoryMetaPath(), "utf8"));
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
        return {};
    }
}

function saveCategoryMeta(meta: { [key: string]: CategoryMeta }) {
    const file = categoryMetaPath();
    const temp = `${file}.part`;
    try {
        fs.writeFileSync(temp, JSON.stringify(meta, null, 2), "utf8");
        fs.renameSync(temp, file);
    } catch (error) {
        // category metadata is best-effort; snapshot can still use deterministic IDs
    }
}

export function getCategoryMetaEntries(): CategoryMetaEntry[] {
    const meta = readCategoryMeta();
    const result: CategoryMetaEntry[] = [];
    for (const [key, value] of Object.entries(meta)) {
        const separator = key.indexOf("\u0001");
        const parentName = separator >= 0 ? key.slice(0, separator) : "";
        const name = separator >= 0 ? key.slice(separator + 1) : key;
        if (!name) {
            continue;
        }
        result.push({
            parentName,
            name,
            icon: value.icon,
            colorHex: value.colorHex,
            order: value.order,
            isArchived: value.isArchived,
            isSystem: value.isSystem,
        });
    }
    return result;
}

export function saveCategoryMetaEntries(entries: CategoryMetaEntry[], replace = false): void {
    const meta = replace ? {} : readCategoryMeta();
    for (const entry of entries) {
        const name = String(entry.name || "").trim();
        if (!name) {
            continue;
        }
        const parentName = String(entry.parentName || "").trim();
        const key = categoryMetaKey(parentName, name);
        const old = meta[key] || {};
        meta[key] = {
            ...old,
            icon: entry.icon !== undefined ? String(entry.icon) : old.icon,
            colorHex: entry.colorHex !== undefined ? String(entry.colorHex) : old.colorHex,
            order: entry.order !== undefined ? Number(entry.order) || 0 : old.order,
            isArchived: entry.isArchived !== undefined ? !!entry.isArchived : old.isArchived,
            isSystem: entry.isSystem !== undefined ? !!entry.isSystem : old.isSystem,
            updatedAt: Date.now(),
            originPlatform: "desktop",
        };
    }
    saveCategoryMeta(meta);
}

export function saveCategoryMetaFromList(categories: SyncCategoryDTO[]) {
    const meta: { [key: string]: CategoryMeta } = {};
    for (const item of categories) {
        const key = `${item.parentName || ""}\u0001${item.name}`;
        meta[key] = {
            syncID: item.syncID,
            updatedAt: Date.parse(item.updatedAt) || Date.now(),
            originPlatform: item.originPlatform || "desktop",
            icon: item.icon,
            colorHex: item.colorHex,
            order: item.order,
            isArchived: item.isArchived,
            isSystem: item.isSystem,
        };
    }
    saveCategoryMeta(meta);
}

const INVALID_CATEGORY_PATTERN = /[\uFFFD\uFFFE\uFFFF]/;

function invalidCategoryText(value: unknown): boolean {
    return INVALID_CATEGORY_PATTERN.test(String(value || ""));
}

export function cleanInvalidCategoryData(): number {
    let parsed: any;
    try {
        parsed = JSON.parse(fs.readFileSync(customCategoryPath, "utf8"));
    } catch (error) {
        return 0;
    }
    let removed = 0;
    let changed = false;
    const clean = (items: CategoryNode[]): CategoryNode[] => {
        const result: CategoryNode[] = [];
        for (const node of items) {
            if (!node) {
                continue;
            }
            const label = String(node.label || "");
            const value = String(node && node.value || "");
            if (invalidCategoryText(value) || (!value && invalidCategoryText(label))) {
                removed += 1;
                continue;
            }
            const children = Array.isArray(node.children) ? clean(node.children) : undefined;
            const next = label && invalidCategoryText(label) ? { ...node, label: value } : { ...node };
            if (next.label !== node.label) {
                changed = true;
            }
            if (children) {
                next.children = children;
            }
            result.push(next);
        }
        return result;
    };
    const cleanArray = (value: any): CategoryNode[] | null => {
        if (!Array.isArray(value)) {
            return null;
        }
        const cleaned = clean(value as CategoryNode[]);
        if (cleaned.length !== value.length || JSON.stringify(cleaned) !== JSON.stringify(value)) {
            changed = true;
        }
        return cleaned;
    };
    if (Array.isArray(parsed)) {
        const cleaned = cleanArray(parsed);
        if (cleaned) {
            parsed = cleaned;
        }
    } else if (parsed && typeof parsed === "object") {
        const category = parsed.category;
        if (category && typeof category === "object") {
            const custom = cleanArray(category.custom);
            if (custom) {
                category.custom = custom;
            }
        }
        const custom = cleanArray(parsed.custom);
        if (custom) {
            parsed.custom = custom;
        }
        const defaultTree = cleanArray(parsed.defaultTree);
        if (defaultTree) {
            parsed.defaultTree = defaultTree;
        }
        const defaults = cleanArray(parsed.default);
        if (defaults) {
            parsed.default = defaults;
        }
    }
    if (!changed) {
        return removed;
    }
    const temp = `${customCategoryPath}.part`;
    fs.writeFileSync(temp, JSON.stringify(parsed, null, 2), "utf8");
    fs.renameSync(temp, customCategoryPath);
    const meta = readCategoryMeta();
    let metaChanged = false;
    for (const key of Object.keys(meta)) {
        if (invalidCategoryText(key)) {
            delete meta[key];
            metaChanged = true;
        }
    }
    if (metaChanged) {
        saveCategoryMeta(meta);
    }
    return removed;
}


function readCategoryNodes(): CategoryNode[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(customCategoryPath, "utf8"));
        if (Array.isArray(parsed)) {
            return parsed;
        }
        if (parsed && parsed.category && Array.isArray(parsed.category.custom)) {
            return parsed.category.custom;
        }
        if (parsed && Array.isArray(parsed.custom)) {
            return parsed.custom;
        }
        if (parsed && Array.isArray(parsed.defaultTree)) {
            return parsed.defaultTree;
        }
        if (parsed && Array.isArray(parsed.default)) {
            return parsed.default;
        }
    } catch (error) {
        // no custom category file
    }
    return [];
}

function collectCategories(nodes: CategoryNode[], parent: string | null, meta: { [key: string]: CategoryMeta }, result: SyncCategoryDTO[], now: number, orderBase: number): number {
    let order = orderBase;
    for (const node of nodes) {
        const name = String(node && node.label ? node.label : node && node.value ? node.value : "").trim();
        if (!name) {
            continue;
        }
        const key = `${parent || ""}\u0001${name}`;
        const info = meta[key] || {};
        const syncID = String(info.syncID || stableCategoryId(name, parent)).toUpperCase();
        const updatedAt = Number(info.updatedAt) || now;
        const icon = info.icon || categoryIconChar(parent || name);
        const colorHex = info.colorHex || categoryColor(parent || name);
        meta[key] = {
            ...info,
            syncID,
            updatedAt,
            originPlatform: info.originPlatform || "desktop",
            icon,
            colorHex,
        };
        result.push({
            syncID,
            updatedAt: new Date(updatedAt).toISOString(),
            deletedAt: null,
            originPlatform: info.originPlatform || "desktop",
            name,
            icon,
            colorHex,
            order: typeof info.order === "number" ? info.order : order,
            parentName: parent,
            isArchived: !!info.isArchived,
            isSystem: !!info.isSystem,
        });
        order += 1;
        if (Array.isArray(node.children) && node.children.length > 0) {
            order = collectCategories(node.children, name, meta, result, now, order);
        }
    }
    return order;
}

async function exportRecords(now: number, tombstones: SyncTombstoneDTO[]): Promise<SyncRecordDTO[]> {
    const rows = await queryAll(
        `SELECT id, syncUuid, updatedAt, deletedAt, originPlatform, date, amount, type, category, subCategory, remark, countInBudget, isDeleted
         FROM record ORDER BY id ASC`
    );
    const result: SyncRecordDTO[] = [];
    for (const row of rows) {
        const deletedAt = nullableIso(row.deletedAt);
        const syncID = String(row.syncUuid || stableRecordId({
            date: new Date(Number(row.date) || now),
            amount: Number(row.amount) || 0,
            typeRaw: row.type === "收入" ? "income" : "expense",
            category: String(row.category || ""),
            subCategory: String(row.subCategory || ""),
            remark: String(row.remark || ""),
            countInBudget: bool(row.countInBudget, true),
        }));
        if (bool(row.isDeleted) || deletedAt) {
            pushTombstone(tombstones, "record", syncID, deletedAt || iso(row.updatedAt, now), now);
            continue;
        }
        result.push({
            syncID,
            updatedAt: iso(row.updatedAt, now),
            deletedAt,
            originPlatform: row.originPlatform || "desktop",
            date: iso(row.date, now),
            amount: Number(row.amount) || 0,
            typeRaw: row.type === "收入" ? "income" : "expense",
            category: String(row.category || ""),
            subCategory: String(row.subCategory || ""),
            remark: String(row.remark || ""),
            countInBudget: bool(row.countInBudget, true),
        });
    }
    return result;
}

async function exportBanks(now: number, tombstones: SyncTombstoneDTO[]): Promise<SyncBankDTO[]> {
    const rows = await queryAll(
        `SELECT id, name, icon, colorHex, sortOrder, syncUuid, updatedAt, deletedAt, originPlatform, isDeleted
         FROM deposit_bank ORDER BY sortOrder ASC, id ASC`
    );
    const result: SyncBankDTO[] = [];
    for (const row of rows) {
        const name = String(row.name || "").trim();
        if (!name) {
            continue;
        }
        const syncID = String(row.syncUuid || stableBankId(name));
        const deletedAt = nullableIso(row.deletedAt);
        if (bool(row.isDeleted) || deletedAt) {
            pushTombstone(tombstones, "bank", syncID, deletedAt || iso(row.updatedAt, now), now);
            continue;
        }
        result.push({
            syncID,
            updatedAt: iso(row.updatedAt, now),
            deletedAt,
            originPlatform: row.originPlatform || "desktop",
            name,
            icon: String(row.icon || ""),
            colorHex: String(row.colorHex || ""),
            order: Number(row.sortOrder) || 0,
        });
    }
    return result;
}

function resolveDepositBankName(bankName: any, bankKey: any): string {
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

async function exportDeposits(now: number, tombstones: SyncTombstoneDTO[]): Promise<SyncDepositDTO[]> {
    const rows = await queryAll(
        `SELECT d.id, d.startDate, d.amount, d.years, d.rate, d.interest, d.sortOrder, d.bankKey,
                COALESCE(b.name, '') AS bankName, b.syncUuid AS bankSyncUuid,
                d.syncUuid, d.updatedAt, d.deletedAt, d.originPlatform, d.isDeleted
         FROM deposit_record d
         LEFT JOIN deposit_bank b ON b.id = CASE
             WHEN d.bankKey LIKE 'c:%' THEN CAST(substr(d.bankKey, 3) AS INTEGER)
             ELSE d.bankId END
         ORDER BY d.sortOrder ASC, d.id ASC`,
        []
    );
    const result: SyncDepositDTO[] = [];
    for (const row of rows) {
        const bankName = resolveDepositBankName(row.bankName, row.bankKey);
        const syncID = String(row.syncUuid || stableDepositId({
            bankName,
            amount: Number(row.amount) || 0,
            startDate: new Date(Number(row.startDate) || now),
            years: Number(row.years) || 0,
            rate: Number(row.rate) || 0,
            interest: Number(row.interest) || 0,
            order: Number(row.sortOrder) || 0,
        }));
        const deletedAt = nullableIso(row.deletedAt);
        if (bool(row.isDeleted) || deletedAt) {
            pushTombstone(tombstones, "deposit", syncID, deletedAt || iso(row.updatedAt, now), now);
            continue;
        }
        result.push({
            syncID,
            updatedAt: iso(row.updatedAt, now),
            deletedAt,
            originPlatform: row.originPlatform || "desktop",
            bankName,
            bankSyncID: String(row.bankSyncUuid || "").toUpperCase(),
            amount: Number(row.amount) || 0,
            startDate: iso(row.startDate, now),
            years: Number(row.years) || 0,
            rate: Number(row.rate) || 0,
            interest: Number(row.interest) || 0,
            order: Number(row.sortOrder) || 0,
        });
    }
    return result;
}

async function exportPayroll(now: number, tombstones: SyncTombstoneDTO[]): Promise<{ salaries: SyncSalaryDTO[]; bonuses: SyncBonusDTO[]; budgets: SyncBudgetDTO[] }> {
    const salaries: SyncSalaryDTO[] = [];
    const bonuses: SyncBonusDTO[] = [];
    const budgets: SyncBudgetDTO[] = [];
    const salaryRows = await queryAll(
        `SELECT id, syncUuid, updatedAt, deletedAt, originPlatform, date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, taxManual, isDeleted
         FROM salary_record ORDER BY id ASC`
    );
    for (const row of salaryRows) {
        const syncID = String(row.syncUuid || stableSalaryId({
            date: new Date(Number(row.date) || now),
            baseSalary: Number(row.baseSalary) || 0,
            overtimePay: Number(row.overtimePay) || 0,
            oneTimeBonus: Number(row.oneTimeBonus) || 0,
            socialInsurance: Number(row.socialInsurance) || 0,
            tax: Number(row.tax) || 0,
            taxRate: Number(row.taxRate) || 0,
        }));
        const deletedAt = nullableIso(row.deletedAt);
        if (bool(row.isDeleted) || deletedAt) {
            pushTombstone(tombstones, "salary", syncID, deletedAt || iso(row.updatedAt, now), now);
            continue;
        }
        salaries.push({
            syncID,
            updatedAt: iso(row.updatedAt, now),
            deletedAt,
            originPlatform: row.originPlatform || "desktop",
            date: iso(row.date, now),
            baseSalary: Number(row.baseSalary) || 0,
            overtimePay: Number(row.overtimePay) || 0,
            oneTimeBonus: Number(row.oneTimeBonus) || 0,
            socialInsurance: Number(row.socialInsurance) || 0,
            tax: Number(row.tax) || 0,
            taxRate: Number(row.taxRate) || 0,
            taxManual: Number(row.taxManual) === 1,
        });
    }
    const bonusRows = await queryAll(
        `SELECT id, syncUuid, updatedAt, deletedAt, originPlatform, date, bonus, tax, taxRate, isDeleted
         FROM annual_bonus ORDER BY id ASC`
    );
    for (const row of bonusRows) {
        const syncID = String(row.syncUuid || stableBonusId({
            date: new Date(Number(row.date) || now),
            bonus: Number(row.bonus) || 0,
            tax: Number(row.tax) || 0,
            taxRate: Number(row.taxRate) || 0,
        }));
        const deletedAt = nullableIso(row.deletedAt);
        if (bool(row.isDeleted) || deletedAt) {
            pushTombstone(tombstones, "bonus", syncID, deletedAt || iso(row.updatedAt, now), now);
            continue;
        }
        bonuses.push({
            syncID,
            updatedAt: iso(row.updatedAt, now),
            deletedAt,
            originPlatform: row.originPlatform || "desktop",
            date: iso(row.date, now),
            bonus: Number(row.bonus) || 0,
            tax: Number(row.tax) || 0,
            taxRate: Number(row.taxRate) || 0,
        });
    }
    const budgetRows = await queryAll(
        `SELECT id, syncUuid, updatedAt, deletedAt, originPlatform, name, amount, isDeleted
         FROM budget_item ORDER BY id ASC`
    );
    for (const row of budgetRows) {
        const name = String(row.name || "").trim();
        if (!name) {
            continue;
        }
        const syncID = String(row.syncUuid || stableBudgetId(name, Number(row.amount) || 0));
        const deletedAt = nullableIso(row.deletedAt);
        if (bool(row.isDeleted) || deletedAt) {
            pushTombstone(tombstones, "budget", syncID, deletedAt || iso(row.updatedAt, now), now);
            continue;
        }
        budgets.push({
            syncID,
            updatedAt: iso(row.updatedAt, now),
            deletedAt,
            originPlatform: row.originPlatform || "desktop",
            name,
            amount: Number(row.amount) || 0,
        });
    }
    return { salaries, bonuses, budgets };
}

async function exportSettings(): Promise<{ budgetSettings?: SyncBudgetSettingsDTO; payrollSettings?: SyncPayrollSettingsDTO }> {
    const rows = await queryAll("SELECT key, value FROM app_setting WHERE key IN ('budget','payroll','overview')", []);
    const result: { budgetSettings?: SyncBudgetSettingsDTO; payrollSettings?: SyncPayrollSettingsDTO } = {};
    let salaryTaxMonthMode: string | undefined;
    let includePayroll: boolean | undefined;
    for (const row of rows) {
        try {
            const value = JSON.parse(String(row.value || "{}"));
            if (row.key === "budget") {
                result.budgetSettings = {
                    cycleEnabled: value.cycleEnabled === true,
                    startDay: Number(value.startDay) || 26,
                    endDay: Number(value.endDay) || 25,
                    incomeMode: value.incomeMode === "next" ? "next" : "current",
                };
            } else if (row.key === "payroll") {
                salaryTaxMonthMode = value.salaryTaxMonthMode === "previous" ? "previous" : "current";
            } else if (row.key === "overview") {
                includePayroll = value.includePayroll !== false;
            }
        } catch (error) {
            // ignore malformed settings; defaults remain
        }
    }
    if (salaryTaxMonthMode !== undefined || includePayroll !== undefined) {
        // 旧版 iOS 把 salaryTaxMonthMode 作为必填字段：只要输出 payrollSettings，
        // 就必须带上该字段，否则旧客户端会在解码整份快照时失败。
        const payrollSettings: SyncPayrollSettingsDTO = {
            salaryTaxMonthMode: salaryTaxMonthMode === undefined ? "current" : salaryTaxMonthMode,
        };
        if (includePayroll !== undefined) {
            payrollSettings.includePayroll = includePayroll;
        }
        result.payrollSettings = payrollSettings;
    }
    return result;
}

export async function exportV2Payload(options: { persistCategoryMeta?: boolean } = {}): Promise<SyncV2Payload> {
    await stampMissingSyncIdentity();
    const now = Date.now();
    const tombstones: SyncTombstoneDTO[] = readPersistedTombstones();
    const records = await exportRecords(now, tombstones);
    const customBanks = await exportBanks(now, tombstones);
    const deposits = await exportDeposits(now, tombstones);
    const payroll = await exportPayroll(now, tombstones);
    const settings = await exportSettings();
    const categoryMeta = readCategoryMeta();
    const categories: SyncCategoryDTO[] = [];
    collectCategories(readCategoryNodes(), null, categoryMeta, categories, now, 0);
    if (options.persistCategoryMeta !== false) {
        saveCategoryMeta(categoryMeta);
    }
    const activeUpdatedAt = new Map<string, number>();
    const addActive = (type: string, list: any[]) => {
        for (const item of list) {
            if (item && item.syncID) {
                activeUpdatedAt.set(tombstoneKey(type, item.syncID), timeOf(item.updatedAt));
            }
        }
    };
    addActive("record", records);
    addActive("category", categories);
    addActive("bank", customBanks);
    addActive("deposit", deposits);
    addActive("salary", payroll.salaries);
    addActive("bonus", payroll.bonuses);
    addActive("budget", payroll.budgets);
    const visibleTombstones = tombstones.filter((item) => {
        const active = activeUpdatedAt.get(tombstoneKey(item.type, item.syncID));
        return active === undefined || active < timeOf(item.deletedAt);
    });
    return {
        schemaVersion: 2,
        deviceID: syncDeviceId(),
        platform: "desktop",
        createdAt: new Date(now).toISOString(),
        device: syncDeviceName(),
        hardware: syncHardware(),
        records,
        categories,
        customBanks,
        deposits,
        salaries: payroll.salaries,
        bonuses: payroll.bonuses,
        budgets: payroll.budgets,
        budgetSettings: settings.budgetSettings,
        payrollSettings: settings.payrollSettings,
        tombstones: visibleTombstones,
    };
}

function writeAtomic(file: string, data: string) {
    const temp = `${file}.part`;
    fs.writeFileSync(temp, data, "utf8");
    fs.renameSync(temp, file);
}

function backupStamp(): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function uniqueBackupFile(folder: string, deviceID: string): string {
    const suffix = String(deviceID || "unknown").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "unknown";
    const stamp = backupStamp();
    let name = `record-backup-${stamp}-${suffix}.json`;
    let index = 1;
    while (fs.existsSync(path.join(folder, name))) {
        name = `record-backup-${stamp}-${suffix}-${index}.json`;
        index += 1;
    }
    return path.join(folder, name);
}

function migrateLegacyStateFiles(folder: string) {
    for (const name of fs.readdirSync(folder)) {
        if (!/^record-state-.*\.json$/i.test(name)) {
            continue;
        }
        const source = path.join(folder, name);
        const target = path.join(folder, `.${name}`);
        try {
            if (fs.existsSync(target)) {
                const sourceTime = fs.statSync(source).mtimeMs;
                const targetTime = fs.statSync(target).mtimeMs;
                if (sourceTime > targetTime) {
                    fs.unlinkSync(target);
                    fs.renameSync(source, target);
                } else {
                    fs.unlinkSync(source);
                }
            } else {
                fs.renameSync(source, target);
            }
        } catch {
            // ignore migration failures; the state file is rewritten below
        }
    }
}

export async function writeV2Files(folder: string): Promise<V2FileResult> {
    fs.mkdirSync(folder, { recursive: true });
    migrateLegacyStateFiles(folder);
    const payload = await exportV2Payload();
    const json = JSON.stringify(payload, null, 2);
    const stateFile = path.join(folder, `.record-state-${payload.deviceID}.json`);
    const backupFile = uniqueBackupFile(folder, payload.deviceID);
    writeAtomic(stateFile, json);
    writeAtomic(backupFile, json);
    const backups = fs.readdirSync(folder)
        .filter((name) => name.startsWith("record-backup-") && name.endsWith(".json"))
        .map((name) => ({ name, time: fs.statSync(path.join(folder, name)).mtimeMs }))
        .sort((left, right) => right.time - left.time);
    for (const item of backups.slice(5)) {
        try {
            fs.unlinkSync(path.join(folder, item.name));
        } catch (error) {
            // ignore prune failures
        }
    }
    return { stateFile, backupFile, payload };
}
