<template>
  <div
    v-if="buttonType === 'all'"
    class="button-style filter-all"
    @click="clickAll()">
    <span class="button-title">{{ L10n.all }}</span>
  </div>
  <div
    v-else-if="buttonType === 'category'"
    class="button-style"
    :class="{ 'is-active': categoryTouched && categoryValue.length > 0 }">
    <span class="button-title-select">{{ L10n.category }}</span>
    <el-cascader
      ref="categorySelect"
      :style="{ width: width, height: height }"
      :placeholder="L10n.category"
      @visible-change="onCategoryChanged"
      v-model="categoryValue"
      :options="categoriesOptions"
      :props="categoryProps"
      filterable
      :show-all-levels="false"
      class="hide-selected-value filter-cascader-control"
      :clearable="false" />
    <button
      class="filter-cascader-hit"
      type="button"
      :aria-label="L10n.category"
      @mousedown.stop
      @mouseup.stop
      @click.stop="clickCategory()"></button>
  </div>
  <div
    v-else-if="buttonType === 'type'"
    class="button-style"
    :class="{ 'is-active': typeTouched && typeValue.length > 0 }">
    <span class="button-title-select">{{ L10n.type }}</span>
    <el-cascader
      ref="typeSelect"
      :style="{ width: width, height: height }"
      @visible-change="onTypeChanged"
      v-model="typeValue"
      :options="typeOptions"
      :props="categoryProps"
      class="filter-cascader-control" />
    <button
      class="filter-cascader-hit"
      type="button"
      :aria-label="L10n.type"
      @mousedown.stop
      @mouseup.stop
      @click.stop="clickType()"></button>
  </div>
  <div
    v-else-if="buttonType === 'remark'"
    class="button-style-search"
    :class="{ 'is-active': remarkValue.length > 0 }">
    <img class="search-reamrk" src="@/assets/remark_search_icon.svg" />
    <el-input
      ref="remarkInput"
      v-model="remarkValue"
      @change="onRemarkChanged"
      @focus="openSearchHistory"
      @click="openSearchHistory"
      @blur="onSearchHistoryBlur"
      @keydown="onSearchKeydown"
      class="button-search"
      :style="{ width: width, height: controlHeight }"
      :placeholder="`${L10n.search_placeholder}`"
      clearable />
    <transition name="search-history-slide">
      <div
        v-if="searchHistoryVisible && searchHistory.length > 0"
        class="search-history-panel"
        @mousedown="onHistoryMouseDown">
        <div class="search-history-header">
          <span>{{ L10n.recent_searches }}</span>
          <button
            class="search-history-clear"
            type="button"
            @mousedown.prevent
            @click.stop="clearAllSearchHistory">
            {{ L10n.clear_search_history }}
          </button>
        </div>
        <ul ref="searchHistoryList" class="search-history-list">
          <li
            v-for="(item, index) in searchHistory"
            :key="item"
            class="search-history-item"
            :class="{ 'is-active': index === activeHistoryIndex }"
            @mouseenter="activeHistoryIndex = index"
            @mousedown.prevent
            @click="applySearchHistory(item)">
            <svg class="search-history-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 2.6a5.4 5.4 0 1 0 0 10.8A5.4 5.4 0 0 0 8 2.6Zm0 1.4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm-.6 1.4v3.2c0 .2.1.4.3.5l2.1 1.2.6-1-1.7-1V5.4H7.4Z" />
            </svg>
            <span class="search-history-keyword" :title="item">{{ item }}</span>
            <button
              class="search-history-remove"
              type="button"
              :aria-label="`删除搜索记录 ${item}`"
              @mousedown.prevent
              @click.stop="removeSearchHistoryItem(item)">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m4.4 4.4 7.2 7.2M11.6 4.4l-7.2 7.2" />
              </svg>
            </button>
          </li>
        </ul>
      </div>
    </transition>
  </div>
  <div
    v-else-if="buttonType === 'time'"
    class="button-style button-time"
    :class="{ 'is-active': timeTouched }"
    @click="clickTime()">
    <span class="button-title">{{ L10n.time }}</span>
    <el-date-picker
      v-model="selectedTime"
      class="time-select"
      popper-class="filter-time-popper"
      @change="onTimeChanged"
      style="width: 1px; height: 1px; padding: 0px; margin: 0px"
      type="datetimerange"
      ref="dateSelect"
      :clearable="false" />
  </div>
</template>

<script lang="ts" setup>
import {
  ref,
  defineProps,
  PropType,
  toRefs,
  watchEffect,
  defineEmits,
  defineExpose,
  onMounted,
  onUnmounted,
  onDeactivated,
  nextTick,
} from "vue";
import L10n from "@/configs/L10n.json";
import { getCategories, accountTypes } from "@/configs/CategoryParser";
import { notifyCenter, NotifyType } from "@/utils/NotifyCenter";
import {
  addSearchHistory,
  clearSearchHistory,
  loadSearchHistory,
  moveHistoryIndex,
  removeSearchHistory,
} from "@/utils/SearchHistory";

interface DatePickerType {
  focus: () => void;
  handleClose: () => void;
}

const dateSelect = ref<DatePickerType | null>(null);
interface InputType {
  focus: () => void;
}
const remarkInput = ref<InputType | null>(null);

interface CategorySelectType {
  // eslint-disable-next-line no-unused-vars
  togglePopperVisible: (visible?: boolean) => void;
}

const categorySelect = ref<CategorySelectType | null>(null);
const typeSelect = ref<CategorySelectType | null>(null);

const categoryProps = {
  expandTrigger: "hover" as const,
  multiple: true,
};
const categoriesOptions = ref(getCategories());
const typeOptions = accountTypes;

// 不预置占位值：否则只点开筛选框再关闭，也会把占位值当成筛选条件导致列表被清空
const categoryValue = ref<string[]>([]);
const typeValue = ref<string[]>([]);
const selectedTime = ref<[Date, Date]>([
  new Date(2000, 10, 10, 10, 10),
  new Date(2000, 10, 11, 10, 10),
]);
const remarkValue = ref("");
const searchHistory = ref<string[]>([]);
const searchHistoryVisible = ref(false);
const searchHistoryList = ref<HTMLElement | null>(null);
const activeHistoryIndex = ref(-1);
let searchHistoryBlurTimer: ReturnType<typeof setTimeout> | null = null;
let historyScrollbarDragging = false;
// 分类/类别带有占位默认值，这里单独记录用户是否真正选择过，避免按钮误显示为已筛选
const categoryTouched = ref(false);
const typeTouched = ref(false);
const timeTouched = ref(false);

const width = ref("");
const height = ref("");
// 搜索框内部输入控件跟随外框内容区高度，避免溢出盖住外框边框
const controlHeight = ref("100%");
const buttonWidth = ref("");

defineExpose({
  setupSelectedTime,
  cleanValues,
});

function setupSelectedTime(dates: Date[]) {
  selectedTime.value = [dates[0], dates[1]];
}

function cleanValues() {
  switch (props.buttonType) {
    case "category":
      categoryValue.value = [];
      categoryTouched.value = false;
      break;
    case "type":
      typeValue.value = [];
      typeTouched.value = false;
      break;
    case "remark":
      remarkValue.value = "";
      break;
    case "time":
      timeTouched.value = false;
      break;
    default:
      break;
  }
}

const props = defineProps({
  buttonType: {
    type: String as PropType<"all" | "category" | "type" | "time" | "remark">,
    default: "remark",
  },
  clickHandler: {
    type: Function as PropType<() => void>,
    default: () => {},
  },
});

const { buttonType } = toRefs(props);

const calculateDimensions = () => {
  switch (props.buttonType) {
    case "category":
    case "type":
    case "time":
      width.value = "30px";
      height.value = "30px";
      buttonWidth.value = "88px";
      break;
    case "all":
      width.value = "30px";
      height.value = "30px";
      buttonWidth.value = "88px";
      break;
    case "remark":
      width.value = "196px";
      height.value = "30px";
      buttonWidth.value = "260px";
      break;
  }
};

watchEffect(() => {
  calculateDimensions();
});

function clickTime() {
  if (dateSelect.value) {
    dateSelect.value.focus();
  }
}

function clickCategory() {
  dateSelect.value?.handleClose();
  typeSelect.value?.togglePopperVisible(false);
  categorySelect.value?.togglePopperVisible();
}

function clickType() {
  dateSelect.value?.handleClose();
  categorySelect.value?.togglePopperVisible(false);
  typeSelect.value?.togglePopperVisible();
}

const emit = defineEmits([
  "update:category",
  "update:type",
  "update:time",
  "update:remark",
  "isAll",
]);

function clickAll() {
  emit("isAll");
}

function onCategoryChanged(isOpen: boolean) {
  if (!isOpen) {
    categoryTouched.value = categoryValue.value.length > 0;
    emit("update:category", categoryValue.value);
  }
}

function onTypeChanged(isOpen: boolean) {
  if (!isOpen) {
    typeTouched.value = typeValue.value.length > 0;
    emit("update:type", typeValue.value);
  }
}

function onTimeChanged() {
  timeTouched.value = true;
  emit("update:time", selectedTime.value);
}

function onRemarkChanged() {
  const keyword = remarkValue.value.trim();
  if (keyword) {
    searchHistory.value = addSearchHistory(keyword);
  }
  closeSearchHistory();
  emit("update:remark", remarkValue.value);
}

function openSearchHistory() {
  if (searchHistoryBlurTimer) {
    clearTimeout(searchHistoryBlurTimer);
    searchHistoryBlurTimer = null;
  }
  historyScrollbarDragging = false;
  searchHistory.value = loadSearchHistory();
  activeHistoryIndex.value = -1;
  searchHistoryVisible.value = searchHistory.value.length > 0;
}

function closeSearchHistory() {
  historyScrollbarDragging = false;
  searchHistoryVisible.value = false;
  activeHistoryIndex.value = -1;
}

function scrollActiveHistoryIntoView() {
  nextTick(() => {
    const item = searchHistoryList.value?.children[activeHistoryIndex.value] as HTMLElement | undefined;
    item?.scrollIntoView({ block: "nearest" });
  });
}

function onSearchKeydown(event: KeyboardEvent) {
  // 中文输入法组合期间不把 Enter 当成搜索提交。
  if (event.isComposing) {
    return;
  }
  if (event.key === "Enter") {
    if (searchHistoryVisible.value && activeHistoryIndex.value >= 0) {
      event.preventDefault();
      const item = searchHistory.value[activeHistoryIndex.value];
      if (item) {
        applySearchHistory(item);
      }
    } else if (remarkValue.value.trim()) {
      event.preventDefault();
      onRemarkChanged();
    }
    return;
  }
  if (!searchHistoryVisible.value || searchHistory.value.length === 0) {
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    activeHistoryIndex.value = moveHistoryIndex(activeHistoryIndex.value, searchHistory.value.length, 1);
    scrollActiveHistoryIntoView();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    activeHistoryIndex.value = moveHistoryIndex(activeHistoryIndex.value, searchHistory.value.length, -1);
    scrollActiveHistoryIntoView();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeSearchHistory();
  }
}

function onHistoryMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  const list = target?.closest(".search-history-list") as HTMLElement | null;
  if (list) {
    const rect = list.getBoundingClientRect();
    const scrollbarZone = Math.max(14, rect.width - list.clientWidth);
    // 浏览器 overlay scrollbar 没有占用 clientWidth，也按右侧区域识别，
    // 允许原生拖拽；其他区域阻止默认行为以保持输入框焦点。
    if (
      target === list &&
      list.scrollHeight > list.clientHeight &&
      event.clientX >= rect.right - scrollbarZone
    ) {
      historyScrollbarDragging = true;
      return;
    }
  }
  event.preventDefault();
}

function onDocumentMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".button-style-search")) {
    return;
  }
  closeSearchHistory();
}

function onDocumentMouseUp() {
  historyScrollbarDragging = false;
}

function onSearchHistoryBlur() {
  if (historyScrollbarDragging) {
    return;
  }
  if (searchHistoryBlurTimer) {
    clearTimeout(searchHistoryBlurTimer);
  }
  searchHistoryBlurTimer = setTimeout(() => {
    searchHistoryBlurTimer = null;
    closeSearchHistory();
  }, 120);
}

function applySearchHistory(keyword: string) {
  remarkValue.value = keyword;
  searchHistory.value = addSearchHistory(keyword);
  closeSearchHistory();
  emit("update:remark", keyword);
}

function removeSearchHistoryItem(keyword: string) {
  searchHistory.value = removeSearchHistory(keyword);
  if (searchHistory.value.length === 0) {
    closeSearchHistory();
  } else if (activeHistoryIndex.value >= searchHistory.value.length) {
    activeHistoryIndex.value = searchHistory.value.length - 1;
  }
  remarkInput.value?.focus();
}

function clearAllSearchHistory() {
  clearSearchHistory();
  searchHistory.value = [];
  closeSearchHistory();
  remarkInput.value?.focus();
}

function registerNotify() {
  notifyCenter.on(NotifyType.CATEGORY_DATA_UPDATE, () => {
    categoriesOptions.value = getCategories();
  });
}

function disableNotify() {
  notifyCenter.off(NotifyType.CATEGORY_DATA_UPDATE, () => {
    categoriesOptions.value = getCategories();
  });
}

onMounted(() => {
  registerNotify();
  searchHistory.value = loadSearchHistory();
  document.addEventListener("mousedown", onDocumentMouseDown);
  document.addEventListener("mouseup", onDocumentMouseUp);
});

onUnmounted(() => {
  disableNotify();
  document.removeEventListener("mousedown", onDocumentMouseDown);
  document.removeEventListener("mouseup", onDocumentMouseUp);
  if (searchHistoryBlurTimer) {
    clearTimeout(searchHistoryBlurTimer);
    searchHistoryBlurTimer = null;
  }
});

onDeactivated(() => {
  disableNotify();
  if (searchHistoryBlurTimer) {
    clearTimeout(searchHistoryBlurTimer);
    searchHistoryBlurTimer = null;
  }
  historyScrollbarDragging = false;
  closeSearchHistory();
});
</script>

<style scoped>
.button-title {
  font-size: 13px;
  font-weight: 500;
  color: #5a6274;
}

.button-title-select {
  font-size: 13px;
  font-weight: 500;
  color: inherit;
  white-space: nowrap;
}

.filter-all {
  width: v-bind("buttonWidth");
  height: v-bind("height");
}

.button-style {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 2px;
  width: v-bind("buttonWidth");
  height: v-bind("height");
  padding: 0 12px;
  background-color: white;
  border: 1px solid #e3e5ea;
  border-radius: 8px;
  color: #5a6274;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease,
    color 0.15s ease;
}

.filter-cascader-control {
  opacity: 0;
  pointer-events: none;
}

.filter-cascader-hit {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.button-style-search {
  position: relative;
  display: flex;
  align-items: center;
  width: v-bind("buttonWidth");
  height: v-bind("height");
  padding: 0 12px;
  background-color: white;
  border: 1px solid #e3e5ea;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}


.search-history-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 60;
  width: 100%;
  overflow: hidden;
  background: #fff;
  border: 1px solid #e3e5ea;
  border-radius: 10px;
  box-shadow: 0 10px 28px rgba(27, 31, 39, 0.14);
}

.search-history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px 6px;
  color: #8b90a0;
  font-size: 11px;
  font-weight: 600;
}

.search-history-clear {
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: #6c5dd3;
  font-size: 11px;
  cursor: pointer;
}

.search-history-clear:hover {
  color: #4f43b8;
}

.search-history-list {
  max-height: 280px;
  margin: 0;
  padding: 2px 4px 4px;
  overflow-y: auto;
  list-style: none;
}

.search-history-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px;
  border-radius: 7px;
  color: #1b1f27;
  cursor: pointer;
}

.search-history-item:hover,
.search-history-item.is-active {
  background: #f3f0fd;
}

.search-history-icon {
  flex: none;
  width: 14px;
  height: 14px;
  fill: #9da2b2;
}

.search-history-keyword {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-history-remove {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  opacity: 0;
  cursor: pointer;
}

.search-history-remove svg {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: #8b90a0;
  stroke-linecap: round;
  stroke-width: 1.2;
}

.search-history-item:hover .search-history-remove {
  opacity: 1;
}

.search-history-remove:hover {
  background: #e8e4fb;
}

.search-history-slide-enter-active,
.search-history-slide-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}

.search-history-slide-enter-from,
.search-history-slide-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.button-style:hover,
.button-style-search:hover {
  border-color: #c9c3ee;
  background-color: #fafafe;
}

/* 搜索框聚焦：与外框一体的柔和反馈，不额外画硬描边 */
.button-style-search:focus-within {
  border-color: #6c5dd3;
  background-color: white;
  box-shadow: var(--record-focus-halo, 0 0 0 3px rgba(108, 93, 211, 0.12));
}

.button-style.is-active,
.button-style-search.is-active {
  border-color: #b7aef0;
  background-color: #f3f0fd;
  color: #6c5dd3;
}

.button-time {
  height: v-bind("height");
}

.search-reamrk {
  width: 16px;
  height: 16px;
  margin-right: 6px;
  opacity: 0.7;
}

:deep(.button-search .el-input__inner) {
  width: v-bind("width") !important;
  font-size: 13px;
  font-weight: 500;
  color: #1b1f27;
}

:deep(.button-search .el-input__inner::placeholder) {
  font-weight: 400;
  color: #a4a9b6;
}

:deep(.el-input__prefix) {
  display: none;
}

/* 如果你在全局样式文件中添加这个样式 */
input[type="number"]::-webkit-inner-spin-button,
input[type="number"]::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

input[type="number"] {
  appearance: textfield;
}

/* 如果你在带有scoped属性的<style>标签中添加这个样式 */
:deep(input[type="number"]::-webkit-inner-spin-button),
:deep(input[type="number"]::-webkit-outer-spin-button) {
  -webkit-appearance: none !important;
  margin: 0 !important;
}

:deep(input[type="number"]) {
  appearance: textfield !important;
}

:deep(.el-cascader .el-input__inner) {
  border: none !important; /* 移除边框 */
  box-shadow: none !important; /* 如果有阴影也一并移除 */
  width: 1px !important;
  height: 30px !important;
}

:deep(.el-input__suffix) {
  width: 14px !important;
  height: 26px !important;
}

:deep(.el-input__wrapper) {
  box-shadow: none !important;
  flex-grow: 0 !important;
  padding: 0px;
  background: transparent;
}

:deep(.button-search .el-input__wrapper) {
  min-height: 0;
  height: 100%;
}

/* 隐藏选中值的样式 */
:deep(.hide-selected-value .el-cascader__tags .el-tag) {
  visibility: hidden;
}

:deep(.el-cascader__tags) {
  visibility: hidden;
}

:deep(.el-date-editor .el-range__icon) {
  visibility: hidden !important;
}

:deep(.el-range-separator) {
  visibility: hidden !important;
}

:deep(.time-select) {
  flex-grow: 0 !important;
  color: white;
}

:global(.filter-time-popper) {
  max-height: calc(100vh - 24px);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}

@media (max-height: 720px) {
  :global(.filter-time-popper) {
    position: fixed !important;
    top: 12px !important;
    left: 50% !important;
    transform: translateX(-50%) !important;
  }
}
</style>
