<template>
  <button
    v-if="items.length > 0 && !panelOpen"
    ref="fabRef"
    class="pending-fab"
    :class="{ 'is-collapsed': fabCollapsed, 'is-left': fabEdge === 'left', 'is-dragging': fabDragging }"
    :style="fabStyle"
    type="button"
    title="打开待确认账单"
    aria-label="打开待确认账单"
    @pointerdown="startFabDrag"
    @click="onFabClick"
  >
    <span class="pending-icon"><el-icon><Bell /></el-icon></span>
    <span class="pending-label">待确认</span>
    <span class="pending-count">{{ items.length }}</span>
  </button>

  <transition name="pending-panel">
    <section
      v-if="panelOpen"
      ref="panelRef"
      class="pending-panel"
      :class="{ 'is-dragging': dragging }"
      :style="panelStyle"
    >
      <div class="pending-panel-inner">
    <header class="pending-header" @pointerdown="startDrag">
      <div class="pending-heading">
        <span class="pending-accent"><el-icon><Bell /></el-icon></span>
        <div class="pending-heading-text">
          <span class="pending-title">待确认账单</span>
          <span class="pending-subtitle">核对后加入账本</span>
        </div>
      </div>
      <span class="pending-total">{{ items.length }}</span>
      <button class="pending-close" type="button" aria-label="关闭" :disabled="confirming" @click="closePanel">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M3.2 3.2l9.6 9.6M12.8 3.2l-9.6 9.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>
    </header>

    <div class="pending-body">
      <div v-if="items.length === 0" class="pending-empty">暂无待确认账单</div>
      <article
        v-for="item in items"
        :key="item.id"
        class="pending-card"
        :class="{ 'is-income': item.typeRaw === 'income' }"
      >
        <div v-if="item.duplicateRecordId" class="pending-duplicate-row">
          <button type="button" class="pending-duplicate" @click="jumpToDuplicate(item)">
            <el-icon><Warning /></el-icon>
            <span>主账单已有，点击对比</span>
          </button>
        </div>

        <div class="pending-row pending-row-main">
          <el-date-picker
            :model-value="dateValue(item)"
            type="date"
            size="small"
            value-format="x"
            format="YYYY-MM-DD"
            :clearable="false"
            :teleported="false"
            placement="auto"
            class="pending-date"
            @update:model-value="updateDate(item, $event)" />
          <el-select
            v-model="item.typeRaw"
            size="small"
            class="pending-type"
            :teleported="false"
            @change="touch(item)">
            <el-option value="expense" :label="L10n.expense" />
            <el-option value="income" :label="L10n.income" />
          </el-select>
          <div
            class="pending-amount-wrap"
            :class="{ 'is-long-amount': String(item.amount).length > 8, 'is-very-long-amount': String(item.amount).length > 10 }"
            :title="String(item.amount)">
            <span class="pending-currency">¥</span>
            <el-input-number
              :model-value="item.amount"
              size="small"
              :min="0"
              :precision="2"
              :controls="false"
              class="pending-amount"
              @update:model-value="updateAmount(item, $event)" />
          </div>
          <button class="pending-remove" type="button" aria-label="删除" title="删除" :disabled="confirming" @click="removeItem(item)">
            <el-icon><Delete /></el-icon>
          </button>
        </div>

        <div class="pending-row pending-row-meta">
          <el-select
            v-model="item.category"
            size="small"
            filterable
            class="pending-category"
            :teleported="false"
            @change="onCategoryChange(item)">
            <el-option v-for="category in categoryOptions" :key="category.label" :label="category.label" :value="category.label" />
          </el-select>
          <el-select
            v-model="item.subCategory"
            size="small"
            filterable
            class="pending-subcategory"
            :teleported="false"
            @change="touch(item)">
            <el-option v-for="sub in subOptions(item)" :key="sub.label" :label="sub.label" :value="sub.label" />
          </el-select>
        </div>

        <div class="pending-row pending-row-note">
          <el-input
            v-model="item.remark"
            size="small"
            placeholder="备注 / 商户"
            class="pending-remark"
            @input="touch(item)" />
          <el-button type="primary" size="small" class="pending-add" :disabled="confirming" @click="confirmItem(item)">
            <el-icon class="pending-add-icon"><Plus /></el-icon>
            <span>添加</span>
          </el-button>
        </div>
      </article>
    </div>

    <footer class="pending-footer">
      <span class="pending-hint">共 {{ items.length }} 条待核对</span>
      <el-button type="primary" size="small" :disabled="items.length === 0 || confirming" @click="confirmAll">全部添加</el-button>
      <el-button size="small" :disabled="confirming" @click="closePanel">关闭</el-button>
      </footer>
      </div>
    </section>
  </transition>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Bell, Delete, Plus, Warning } from "@element-plus/icons-vue";
import L10n from "@/configs/L10n.json";
import { PendingBillItem } from "@/models/PendingBill";
import { CategoryItem, getCategories } from "@/configs/CategoryParser";
import {
  confirmPendingBill,
  deletePendingBill,
  fetchPendingBills,
  savePendingBills,
} from "@/utils/PendingBillsManager";
import { notifyCenter, NotifyType } from "@/utils/NotifyCenter";
import { IpcType } from "@/models/IpcResponse";

const items = ref<PendingBillItem[]>([]);
const panelOpen = ref(false);
const categoryOptions = ref<CategoryItem[]>(getCategories());
const panelPosition = ref({ x: 0, y: 0 });
const positionReady = ref(false);
const dragging = ref(false);
const confirming = ref(false);
const panelRef = ref<HTMLElement | null>(null);
let dragX = 0;
let dragY = 0;
let dragTargetX = 0;
let dragTargetY = 0;
let dragWidth = 0;
let dragHeight = 0;
let dragFrame = 0;
let startX = 0;
let startY = 0;

const fabRef = ref<HTMLButtonElement | null>(null);
const fabPosition = ref<{ x: number; y: number } | null>(null);
const fabCollapsed = ref(false);
const fabEdge = ref<"left" | "right" | null>(null);
const fabDragging = ref(false);
let fabStartX = 0;
let fabStartY = 0;
let fabStartLeft = 0;
let fabStartTop = 0;
let fabTargetX = 0;
let fabTargetY = 0;
let fabFrame = 0;
let fabMoved = false;
let suppressFabClick = false;
let fabClickTimer: number | null = null;
let panelOpenTimer: number | null = null;

// 与 CSS 尺寸保持一致；收起/展开动画期间 offsetWidth 仍是过渡中的值，
// 因此吸附位置必须按目标尺寸计算，不能读当前宽度。
const FAB_EXPANDED_WIDTH = 136;
const FAB_COLLAPSED_WIDTH = 40;
const FAB_HEIGHT = 44;
const FAB_STATE_KEY = "record.pending.fab-state.v1";
let fabStateTimer: number | null = null;

interface FabPersistedState {
  x: number;
  y: number;
  collapsed: boolean;
  edge: "left" | "right" | null;
}

function readFabState(): FabPersistedState | null {
  try {
    const value = JSON.parse(localStorage.getItem(FAB_STATE_KEY) || "null");
    if (!value || !Number.isFinite(Number(value.x)) || !Number.isFinite(Number(value.y))) {
      return null;
    }
    const edge = value.edge === "left" || value.edge === "right" ? value.edge : null;
    return {
      x: Number(value.x),
      y: Number(value.y),
      collapsed: value.collapsed === true,
      edge,
    };
  } catch (error) {
    return null;
  }
}

function persistFabStateNow() {
  if (!fabPosition.value) {
    return;
  }
  try {
    localStorage.setItem(FAB_STATE_KEY, JSON.stringify({
      x: fabPosition.value.x,
      y: fabPosition.value.y,
      collapsed: fabCollapsed.value,
      edge: fabEdge.value,
    }));
  } catch (error) {
    // 本地存储不可用时不影响悬浮按钮本身
  }
}

function saveFabState() {
  if (fabStateTimer) {
    window.clearTimeout(fabStateTimer);
  }
  fabStateTimer = window.setTimeout(() => {
    fabStateTimer = null;
    persistFabStateNow();
  }, 120);
}

const savedFabState = readFabState();
if (savedFabState) {
  fabPosition.value = { x: savedFabState.x, y: savedFabState.y };
  fabCollapsed.value = savedFabState.collapsed;
  fabEdge.value = savedFabState.edge;
}

watch([fabPosition, fabCollapsed, fabEdge], saveFabState, { deep: true });
watch(items, () => nextTick(clampFabPosition));

const panelStyle = computed(() => ({
  transform: `translate3d(${panelPosition.value.x}px, ${panelPosition.value.y}px, 0)`,
}));

const fabStyle = computed(() => {
  const position = fabPosition.value;
  if (!position) {
    return {};
  }
  return {
    left: `${position.x}px`,
    top: `${position.y}px`,
    right: "auto",
    bottom: "auto",
  };
});

function dateValue(item: PendingBillItem): number {
  const timestamp = new Date(item.date).getTime();
  return isNaN(timestamp) ? Date.now() : timestamp;
}

function subOptions(item: PendingBillItem): { label: string; value: string }[] {
  const category = categoryOptions.value.find((entry) => entry.label === item.category);
  return category && category.children ? category.children : [];
}

function ensurePosition() {
    const width = Math.min(390, window.innerWidth - 24);
    const height = Math.min(560, window.innerHeight - 24);
    panelPosition.value = {
        x: Math.max(12, window.innerWidth - width - 24),
        y: Math.max(12, window.innerHeight - height - 24),
    };
    positionReady.value = true;
}

function clampFabPosition() {
  const fab = fabRef.value;
  const position = fabPosition.value;
  if (!fab || !position) {
    return;
  }
  const width = fabCollapsed.value ? FAB_COLLAPSED_WIDTH : FAB_EXPANDED_WIDTH;
  const height = FAB_HEIGHT;
  const maxX = Math.max(0, window.innerWidth - width);
  const maxY = Math.max(8, window.innerHeight - height - 8);
  let x = Math.min(Math.max(fabCollapsed.value ? 0 : 8, position.x), maxX);
  if (fabCollapsed.value && fabEdge.value) {
    x = fabEdge.value === "left" ? 0 : maxX;
  }
  fabPosition.value = {
    x,
    y: Math.min(Math.max(8, position.y), maxY),
  };
}

function startFabDrag(event: PointerEvent) {
  if (event.button !== 0) {
    return;
  }
  const fab = fabRef.value;
  if (!fab) {
    return;
  }
  const rect = fab.getBoundingClientRect();
  fabStartX = event.clientX;
  fabStartY = event.clientY;
  fabStartLeft = rect.left;
  fabStartTop = rect.top;
  fabTargetX = rect.left;
  fabTargetY = rect.top;
  fabMoved = false;
  fabDragging.value = false;
  suppressFabClick = false;
  cancelPanelOpenTimer();
  if (!fabPosition.value) {
    fabPosition.value = { x: rect.left, y: rect.top };
  }
  window.addEventListener("pointermove", onFabDrag);
  window.addEventListener("pointerup", stopFabDrag, { once: true });
  window.addEventListener("pointercancel", stopFabDrag, { once: true });
}

function flushFabDrag() {
  fabFrame = 0;
  const fab = fabRef.value;
  if (fab) {
    fab.style.left = `${fabTargetX}px`;
    fab.style.top = `${fabTargetY}px`;
    fab.style.right = "auto";
    fab.style.bottom = "auto";
  }
}

function onFabDrag(event: PointerEvent) {
  const fab = fabRef.value;
  if (!fab) {
    return;
  }
  const dx = event.clientX - fabStartX;
  const dy = event.clientY - fabStartY;
  if (!fabMoved && Math.abs(dx) + Math.abs(dy) < 4) {
    return;
  }
  fabMoved = true;
  fabDragging.value = true;
  const width = fab.offsetWidth;
  const height = fab.offsetHeight;
  fabTargetX = Math.min(Math.max(0, fabStartLeft + dx), Math.max(0, window.innerWidth - width));
  fabTargetY = Math.min(Math.max(8, fabStartTop + dy), Math.max(8, window.innerHeight - height - 8));
  if (!fabFrame) {
    fabFrame = requestAnimationFrame(flushFabDrag);
  }
}

function stopFabDrag() {
  if (fabFrame) {
    cancelAnimationFrame(fabFrame);
    fabFrame = 0;
  }
  window.removeEventListener("pointermove", onFabDrag);
  const fab = fabRef.value;
  if (!fab || !fabMoved) {
    fabDragging.value = false;
    return;
  }
  const rect = fab.getBoundingClientRect();
  const edgeThreshold = 28;
  const collapsed = rect.left <= edgeThreshold || rect.left + rect.width >= window.innerWidth - edgeThreshold;
  if (collapsed) {
    fabCollapsed.value = true;
    fabEdge.value = rect.left <= edgeThreshold ? "left" : "right";
    fabTargetX = fabEdge.value === "left" ? 0 : window.innerWidth - FAB_COLLAPSED_WIDTH;
    fabTargetY = Math.min(Math.max(8, rect.top), Math.max(8, window.innerHeight - FAB_HEIGHT - 8));
  } else {
    fabCollapsed.value = false;
    fabEdge.value = null;
    fabTargetX = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - FAB_EXPANDED_WIDTH - 8));
    fabTargetY = Math.min(Math.max(8, rect.top), Math.max(8, window.innerHeight - FAB_HEIGHT - 8));
  }
  fabPosition.value = { x: fabTargetX, y: fabTargetY };
  fabDragging.value = false;
  nextTick(clampFabPosition);
  suppressFabClick = true;
  if (fabClickTimer) {
    window.clearTimeout(fabClickTimer);
  }
  fabClickTimer = window.setTimeout(() => {
    suppressFabClick = false;
    fabClickTimer = null;
  }, 80);
}

function cancelPanelOpenTimer() {
  if (panelOpenTimer) {
    window.clearTimeout(panelOpenTimer);
    panelOpenTimer = null;
  }
}

function onFabClick() {
  if (suppressFabClick) {
    suppressFabClick = false;
    return;
  }
  // 无论当前是收起还是展开形态，点击都直接打开面板。
  openPanel();
}

function openPanel() {
  if (!positionReady.value) {
    ensurePosition();
  }
  panelOpen.value = true;
  // 打开面板时刷新一次，确保主账单刚新增/修改后重复标识是最新的
  void loadPending();
  window.requestAnimationFrame(() => {
    clampPosition();
    const body = panelRef.value?.querySelector(".pending-body") as HTMLElement | null;
    if (body) {
      body.scrollTop = 0;
    }
  });
}

function closePanel() {
  panelOpen.value = false;
}

function clampPosition() {
    const panel = panelRef.value;
    if (!panel) {
        return;
    }
    const maxX = Math.max(12, window.innerWidth - panel.offsetWidth - 12);
    const maxY = Math.max(12, window.innerHeight - panel.offsetHeight - 12);
    panelPosition.value = {
        x: Math.min(Math.max(12, panelPosition.value.x), maxX),
        y: Math.min(Math.max(12, panelPosition.value.y), maxY),
    };
}

function startDrag(event: PointerEvent) {
    if (event.button !== 0) {
        return;
    }
    const target = event.target as HTMLElement;
    if (target.closest("button, input, .el-select, .el-input, .el-date-editor, .el-button")) {
        return;
    }
    const panel = panelRef.value;
    if (!panel) {
        return;
    }
    const rect = panel.getBoundingClientRect();
    dragX = panelPosition.value.x;
    dragY = panelPosition.value.y;
    dragTargetX = dragX;
    dragTargetY = dragY;
    dragWidth = rect.width;
    dragHeight = rect.height;
    startX = event.clientX;
    startY = event.clientY;
    dragging.value = true;
    window.addEventListener("pointermove", onDrag);
    window.addEventListener("pointerup", stopDrag, { once: true });
    window.addEventListener("pointercancel", stopDrag, { once: true });
    event.preventDefault();
}

function flushDrag() {
    dragFrame = 0;
    const panel = panelRef.value;
    if (panel) {
        panel.style.transform = `translate3d(${dragTargetX}px, ${dragTargetY}px, 0)`;
    }
}

function onDrag(event: PointerEvent) {
    if (!dragging.value) {
        return;
    }
    dragTargetX = Math.min(
        Math.max(12, dragX + event.clientX - startX),
        Math.max(12, window.innerWidth - dragWidth - 12)
    );
    dragTargetY = Math.min(
        Math.max(12, dragY + event.clientY - startY),
        Math.max(12, window.innerHeight - dragHeight - 12)
    );
    if (!dragFrame) {
        dragFrame = requestAnimationFrame(flushDrag);
    }
}

function stopDrag() {
    if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
    }
    dragging.value = false;
    panelPosition.value = { x: dragTargetX, y: dragTargetY };
    window.removeEventListener("pointermove", onDrag);
}

function applyItems(next: PendingBillItem[]) {
  items.value = next;
  localDirty = false;
  if (next.length === 0) {
    panelOpen.value = false;
  }
}

let saveTimer: number | null = null;
let editRevision = 0;
let saveRequest = 0;
let localDirty = false;
function scheduleSave() {
  if (saveTimer) {
    window.clearTimeout(saveTimer);
  }
  saveTimer = window.setTimeout(async () => {
    saveTimer = null;
    const revision = editRevision;
    const request = ++saveRequest;
    try {
      const result = await savePendingBills(items.value);
      // 保存请求在途期间又发生了编辑或确认/删除时，不能让旧响应覆盖本地状态。
      if (revision === editRevision && request === saveRequest) {
        applyItems(result.items);
      }
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
    }
  }, 300);
}

function touch(item: PendingBillItem) {
  item.updatedAt = new Date().toISOString();
  editRevision += 1;
  localDirty = true;
  scheduleSave();
}

function updateDate(item: PendingBillItem, value: number | string | null) {
  if (!value) {
    return;
  }
  const date = new Date(Number(value));
  if (!isNaN(date.getTime())) {
    item.date = date.toISOString();
    touch(item);
  }
}

function updateAmount(item: PendingBillItem, value: number | undefined) {
  item.amount = Number(value) || 0;
  touch(item);
}

function onCategoryChange(item: PendingBillItem) {
  const category = categoryOptions.value.find((entry) => entry.label === item.category);
  item.subCategory = category && category.children && category.children[0] ? category.children[0].label : "";
  touch(item);
}

function jumpToDuplicate(item: PendingBillItem) {
  if (!item.duplicateRecordId) {
    return;
  }
  notifyCenter.emit(NotifyType.NAVIGATE_TO_RECORD, {
    id: item.duplicateRecordId,
    date: item.date,
  });
}

async function removeItem(item: PendingBillItem) {
  if (confirming.value) {
    return;
  }
  editRevision += 1;
  saveRequest += 1;
  try {
    const result = await deletePendingBill(item.id);
    applyItems(result.items);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
  }
}

async function confirmItem(item: PendingBillItem) {
  if (confirming.value) {
    return;
  }
  editRevision += 1;
  saveRequest += 1;
  confirming.value = true;
  try {
    const result = await confirmPendingBill(item.id);
    applyItems(result.items);
    if (result.record) {
      notifyCenter.emit(NotifyType.CREATE_RECORD_SUCCESS, result.record);
      ElMessage.success(L10n.pending_added);
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
  } finally {
    confirming.value = false;
  }
}

async function confirmAll() {
  if (confirming.value) {
    return;
  }
  const duplicateCount = items.value.filter((item) => !!item.duplicateRecordId).length;
  const ids = items.value.map((item) => item.id);
  editRevision += 1;
  saveRequest += 1;
  confirming.value = true;
  try {
    if (duplicateCount > 0) {
      try {
        await ElMessageBox.confirm(
          L10n.pending_duplicate_message.replace("{count}", String(duplicateCount)),
          L10n.pending_duplicate_title,
          {
            confirmButtonText: L10n.pending_continue_add,
            cancelButtonText: L10n.pending_review_first,
            type: "warning",
            distinguishCancelAndClose: true,
            closeOnClickModal: false,
            customClass: "pending-duplicate-dialog",
          }
        );
      } catch (error) {
        return;
      }
    }
    let added = 0;
    for (const id of ids) {
      try {
        const result = await confirmPendingBill(id);
        applyItems(result.items);
        if (result.record) {
          added += 1;
          notifyCenter.emit(NotifyType.CREATE_RECORD_SUCCESS, result.record);
        }
      } catch (error) {
        ElMessage.error(error instanceof Error ? error.message : L10n.system_error);
        return;
      }
    }
    if (added > 0) {
      ElMessage.success(L10n.pending_added);
    }
  } finally {
    confirming.value = false;
  }
}

async function loadPending() {
  if (localDirty) {
    return;
  }
  const revision = editRevision;
  try {
    const result = await fetchPendingBills();
    if (revision === editRevision) {
      applyItems(result.items);
    }
  } catch (error) {
    // 没有同步目录或文件时静默
  }
}

let unsubscribe: (() => void) | null = null;

onMounted(() => {
  loadPending();
  categoryOptions.value = getCategories();
  nextTick(clampFabPosition);
  unsubscribe = window.electron.ipcRenderer.on(IpcType.PENDING_BILLS_EVENT, (payload: any) => {
    // 本地还有未落盘编辑时，不用文件广播覆盖当前输入。
    if (localDirty || saveTimer || confirming.value) {
      return;
    }
    if (payload && Array.isArray(payload.items)) {
      applyItems(payload.items);
    }
  });
  window.addEventListener("resize", clampPosition);
  window.addEventListener("resize", clampFabPosition);
});

onBeforeUnmount(() => {
  if (fabStateTimer) {
    window.clearTimeout(fabStateTimer);
    fabStateTimer = null;
  }
  persistFabStateNow();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  window.removeEventListener("resize", clampPosition);
  window.removeEventListener("resize", clampFabPosition);
  window.removeEventListener("pointermove", onDrag);
  window.removeEventListener("pointermove", onFabDrag);
  window.removeEventListener("pointerup", stopFabDrag);
  window.removeEventListener("pointercancel", stopFabDrag);
  window.removeEventListener("pointerup", stopDrag);
  window.removeEventListener("pointercancel", stopDrag);
  if (dragFrame) {
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
  }
  if (fabFrame) {
    cancelAnimationFrame(fabFrame);
    fabFrame = 0;
  }
  if (fabClickTimer) {
    window.clearTimeout(fabClickTimer);
    fabClickTimer = null;
  }
  cancelPanelOpenTimer();
  if (saveTimer) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
});
</script>

<style scoped>
.pending-panel-inner {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

.pending-panel-enter-active,
.pending-panel-leave-active {
  transition: opacity 0.18s ease;
}

.pending-panel-enter-active .pending-panel-inner,
.pending-panel-leave-active .pending-panel-inner {
  transition: opacity 0.18s ease, transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.pending-panel-enter-from,
.pending-panel-leave-to {
  opacity: 0;
}

.pending-panel-enter-from .pending-panel-inner,
.pending-panel-leave-to .pending-panel-inner {
  opacity: 0;
  transform: translateY(8px) scale(0.985);
}

.pending-fab {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 3000;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 136px;
  height: 44px;
  padding: 0 14px;
  color: #ffffff;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  background: linear-gradient(135deg, #7667dd 0%, #6353cf 100%);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 22px;
  box-shadow: 0 10px 24px rgba(99, 83, 207, 0.3);
  touch-action: none;
  user-select: none;
  transition: width 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), padding 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), gap 0.22s ease, border-radius 0.22s ease, box-shadow 0.2s ease, transform 0.16s ease, filter 0.16s ease;
}

.pending-fab:hover {
  filter: brightness(1.06);
  box-shadow: 0 12px 28px rgba(99, 83, 207, 0.38);
  transform: translateY(-1px);
}

.pending-icon {
  display: inline-grid;
  flex: 0 0 auto;
  place-items: center;
  width: 26px;
  height: 26px;
  background-color: rgba(255, 255, 255, 0.16);
  border-radius: 9px;
  transition: width 0.22s ease, height 0.22s ease, background-color 0.22s ease;
}

.pending-fab:active {
  transform: translateY(0);
}

.pending-fab.is-dragging {
  cursor: grabbing;
  transition: none;
}

.pending-fab.is-collapsed {
  gap: 2px;
  width: 40px;
  height: 44px;
  padding: 0 2px;
  border-radius: 14px 0 0 14px;
  box-shadow: -6px 10px 24px rgba(77, 64, 160, 0.22);
}

.pending-fab.is-collapsed.is-left {
  border-radius: 0 14px 14px 0;
  box-shadow: 6px 10px 24px rgba(77, 64, 160, 0.22);
}

.pending-fab.is-collapsed:hover {
  box-shadow: -6px 10px 28px rgba(77, 64, 160, 0.28);
}

.pending-fab.is-collapsed.is-left:hover {
  box-shadow: 6px 10px 28px rgba(77, 64, 160, 0.28);
}

.pending-fab.is-collapsed .pending-label {
  max-width: 0;
  opacity: 0;
  transform: translateX(-4px);
}

.pending-fab.is-collapsed .pending-icon {
  width: 14px;
  height: 14px;
  background-color: transparent;
  border-radius: 0;
}

.pending-fab.is-collapsed .pending-icon .el-icon {
  font-size: 14px;
}

.pending-fab.is-collapsed .pending-count {
  min-width: 14px;
  height: 16px;
  padding: 0 2px;
  background-color: rgba(255, 255, 255, 0.2);
  border-radius: 8px;
  font-size: 9px;
}

.pending-label {
  max-width: 48px;
  overflow: hidden;
  white-space: nowrap;
  opacity: 1;
  transform: translateX(0);
  transition: max-width 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.14s ease, transform 0.22s ease;
}

.pending-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  background-color: rgba(255, 255, 255, 0.2);
  border-radius: 10px;
  font-size: 11px;
  line-height: 1;
  text-align: center;
}

.pending-panel {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 3001;
  display: flex;
  flex-direction: column;
  width: min(390px, calc(100vw - 24px));
  max-height: min(560px, calc(100vh - 24px));
  background-color: #ffffff;
  border: 1px solid rgba(44, 48, 63, 0.08);
  border-radius: 16px;
  box-shadow: 0 24px 64px rgba(27, 31, 39, 0.2), 0 6px 18px rgba(27, 31, 39, 0.08);
  overflow: hidden;
  contain: layout paint;
  will-change: transform;
}

.pending-panel.is-dragging {
  box-shadow: 0 16px 40px rgba(27, 31, 39, 0.18);
}

.pending-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 0 12px 0 14px;
  background: linear-gradient(180deg, #fbfaff 0%, #ffffff 100%);
  border-bottom: 1px solid #f0eef8;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.pending-header:active {
  cursor: grabbing;
}

.pending-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.pending-accent {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 28px;
  height: 28px;
  color: #6c5dd3;
  background-color: #efecfb;
  border-radius: 9px;
  font-size: 15px;
}

.pending-heading-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.pending-title {
  color: #232733;
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

.pending-subtitle {
  color: #9aa0ad;
  font-size: 10px;
  line-height: 14px;
}

.pending-total {
  min-width: 20px;
  margin-left: auto;
  padding: 2px 6px;
  color: #6c5dd3;
  background-color: #efecfb;
  border-radius: 9px;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}

.pending-close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: #7b8190;
  background: transparent;
  border: none;
  border-radius: 8px;
  cursor: pointer;
}

.pending-close:hover:not(:disabled) {
  color: #5a4cc0;
  background-color: #f0edfb;
}

.pending-close:disabled {
  cursor: default;
  opacity: 0.45;
}

.pending-body {
  flex: 1;
  min-height: 0;
  padding: 12px;
  overflow-y: auto;
  background-color: #f7f7fb;
}

.pending-body::-webkit-scrollbar {
  width: 6px;
}

.pending-body::-webkit-scrollbar-thumb {
  background-color: #dddbe8;
  border-radius: 3px;
}

.pending-body::-webkit-scrollbar-thumb:hover {
  background-color: #c9c5dc;
}

.pending-empty {
  padding: 28px 0;
  color: #9aa0ad;
  font-size: 12px;
  text-align: center;
}

.pending-card {
  position: relative;
  padding: 11px 11px 11px 14px;
  background-color: #ffffff;
  border: 1px solid #eef0f5;
  border-radius: 12px;
  box-shadow: 0 2px 7px rgba(27, 31, 39, 0.045);
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
}

.pending-card::before {
  position: absolute;
  top: 12px;
  bottom: 12px;
  left: 0;
  width: 3px;
  background-color: #e5484d;
  border-radius: 0 3px 3px 0;
  content: "";
}

.pending-card.is-income::before {
  background-color: #2f9e6e;
}

.pending-card:hover {
  background-color: #ffffff;
  border-color: #e1dbf4;
  box-shadow: 0 4px 14px rgba(108, 93, 211, 0.07);
}

.pending-card + .pending-card {
  margin-top: 10px;
}

.pending-row {
  display: grid;
  align-items: center;
  gap: 8px;
}

.pending-row-main {
  grid-template-columns: 116px 62px minmax(0, 1fr) 24px;
  gap: 6px;
}

.pending-row-main > * {
  min-width: 0;
}

.pending-row-meta {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  width: calc(100% - 30px);
  gap: 10px;
  margin-top: 8px;
}

.pending-row-note {
  grid-template-columns: minmax(0, 1fr) auto;
  margin-top: 8px;
}

.pending-duplicate-row {
  margin-bottom: 8px;
}

.pending-duplicate {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 5px 9px;
  color: #9a6700;
  background-color: #fff7e6;
  border: 1px solid #f5d89a;
  border-radius: 6px;
  font-family: inherit;
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}

.pending-duplicate:hover {
  color: #7a5100;
  background-color: #ffefcf;
  border-color: #ecc66b;
}

.pending-duplicate .el-icon {
  flex: 0 0 auto;
  font-size: 13px;
}

.pending-row-main :deep(.pending-date.el-input) {
  width: 116px;
  min-width: 116px;
}

.pending-type {
  width: 62px;
  min-width: 62px;
}

.pending-amount-wrap {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

.pending-currency {
  position: absolute;
  left: 8px;
  z-index: 1;
  color: #8b90a0;
  font-size: 12px;
  font-weight: 600;
  pointer-events: none;
}

.pending-amount {
  width: 100%;
}

.pending-amount :deep(.el-input__inner) {
  padding-left: 20px;
  color: #e5484d;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.pending-amount-wrap.is-long-amount :deep(.el-input__inner) {
  padding-left: 18px;
  font-size: 11px;
}

.pending-amount-wrap.is-very-long-amount :deep(.el-input__inner) {
  padding-left: 16px;
  font-size: 10px;
}

.pending-card.is-income .pending-amount :deep(.el-input__inner) {
  color: #2f9e6e;
}

.pending-card :deep(.el-input__wrapper),
.pending-card :deep(.el-select__wrapper) {
  background-color: #f8f8fc;
  border-radius: 8px;
  box-shadow: inset 0 0 0 1px #eef0f5;
  transition: background-color 0.15s ease, box-shadow 0.15s ease;
}

.pending-card :deep(.el-input__wrapper:hover),
.pending-card :deep(.el-select__wrapper:hover) {
  background-color: #fbfaff;
  box-shadow: inset 0 0 0 1px #ded8f3;
}

.pending-card :deep(.el-input__wrapper.is-focus),
.pending-card :deep(.el-select__wrapper.is-focused) {
  background-color: #ffffff;
  box-shadow: inset 0 0 0 1px #b8abea;
}

.pending-category,
.pending-subcategory,
.pending-remark {
  width: 100%;
  min-width: 0;
}

.pending-remove {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: #b6bac5;
  background: transparent;
  border: none;
  border-radius: 7px;
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.pending-remove:hover:not(:disabled) {
  color: #e5484d;
  background-color: #fdecec;
}

.pending-remove:disabled {
  cursor: default;
  opacity: 0.45;
}

.pending-add {
  height: 28px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 12px;
}

.pending-add-icon {
  margin-right: 3px;
}

.pending-footer {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background-color: #ffffff;
  border-top: 1px solid #f0eef8;
}

.pending-hint {
  margin-right: auto;
  color: #9aa0ad;
  font-size: 11px;
}
</style>
