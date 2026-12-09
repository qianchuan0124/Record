export const SEARCH_HISTORY_KEY = "record.search.history.v2";
export const SEARCH_HISTORY_LIMIT = 10;

type SearchHistoryStorage = Pick<Storage, "getItem" | "setItem">;

function storageOrLocal(storage?: SearchHistoryStorage): SearchHistoryStorage {
    return storage || window.localStorage;
}

function normalizeKeyword(value: unknown): string {
    return String(value || "").trim();
}

function uniqueKeywords(values: unknown[]): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const value of values) {
        const keyword = normalizeKeyword(value);
        const key = keyword.toLocaleLowerCase();
        if (!keyword || seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(keyword);
        if (result.length >= SEARCH_HISTORY_LIMIT) {
            break;
        }
    }
    return result;
}

export function loadSearchHistory(storage?: SearchHistoryStorage): string[] {
    try {
        const raw = storageOrLocal(storage).getItem(SEARCH_HISTORY_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? uniqueKeywords(parsed) : [];
    } catch (error) {
        return [];
    }
}

export function addSearchHistory(keyword: string, storage?: SearchHistoryStorage): string[] {
    const normalized = normalizeKeyword(keyword);
    if (!normalized) {
        return loadSearchHistory(storage);
    }
    let target: SearchHistoryStorage;
    try {
        target = storageOrLocal(storage);
    } catch (error) {
        return [normalized];
    }
    const history = loadSearchHistory(target).filter(
        (item) => item.toLocaleLowerCase() !== normalized.toLocaleLowerCase()
    );
    const next = [normalized, ...history].slice(0, SEARCH_HISTORY_LIMIT);
    try {
        target.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
    } catch (error) {
        // 存储失败不影响本次搜索；下次打开时最多没有历史记录。
    }
    return next;
}


export function moveHistoryIndex(current: number, length: number, step: 1 | -1): number {
    if (length <= 0) {
        return -1;
    }
    if (current < 0) {
        return step > 0 ? 0 : length - 1;
    }
    return (current + step + length) % length;
}

export function removeSearchHistory(keyword: string, storage?: SearchHistoryStorage): string[] {
    const key = normalizeKeyword(keyword).toLocaleLowerCase();
    let target: SearchHistoryStorage;
    try {
        target = storageOrLocal(storage);
    } catch (error) {
        return [];
    }
    const next = loadSearchHistory(target).filter(
        (item) => item.toLocaleLowerCase() !== key
    );
    try {
        target.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
    } catch (error) {
        // 存储失败不影响当前页面内的历史列表。
    }
    return next;
}

export function clearSearchHistory(storage?: SearchHistoryStorage): void {
    try {
        storageOrLocal(storage).setItem(SEARCH_HISTORY_KEY, "[]");
    } catch (error) {
        // 清空失败时保留内存列表由调用方处理。
    }
}
