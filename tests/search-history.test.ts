import {
    SEARCH_HISTORY_LIMIT,
    addSearchHistory,
    clearSearchHistory,
    loadSearchHistory,
    moveHistoryIndex,
    removeSearchHistory,
} from "@/utils/SearchHistory";

function memoryStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
    };
}

describe("search history", () => {
    it("deduplicates, moves hits to the front and keeps only ten items", () => {
        const storage = memoryStorage();
        for (let index = 0; index < SEARCH_HISTORY_LIMIT + 2; index += 1) {
            addSearchHistory(`关键词${index}`, storage);
        }
        expect(loadSearchHistory(storage)).toHaveLength(SEARCH_HISTORY_LIMIT);
        expect(loadSearchHistory(storage)[0]).toBe(`关键词${SEARCH_HISTORY_LIMIT + 1}`);

        addSearchHistory("关键词5", storage);
        const history = loadSearchHistory(storage);
        expect(history[0]).toBe("关键词5");
        expect(history.filter((item) => item === "关键词5")).toHaveLength(1);
    });

    it("removes one item, clears all items and ignores malformed storage", () => {
        const storage = memoryStorage();
        addSearchHistory("房租", storage);
        addSearchHistory("工资", storage);
        expect(removeSearchHistory("房租", storage)).toEqual(["工资"]);
        clearSearchHistory(storage);
        expect(loadSearchHistory(storage)).toEqual([]);

        storage.setItem("record.search.history.v2", "{bad json");
        expect(loadSearchHistory(storage)).toEqual([]);
    });

    it("wraps keyboard navigation in both directions", () => {
        expect(moveHistoryIndex(-1, 3, 1)).toBe(0);
        expect(moveHistoryIndex(-1, 3, -1)).toBe(2);
        expect(moveHistoryIndex(2, 3, 1)).toBe(0);
        expect(moveHistoryIndex(0, 3, -1)).toBe(2);
        expect(moveHistoryIndex(0, 0, 1)).toBe(-1);
    });
});
