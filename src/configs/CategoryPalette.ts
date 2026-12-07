const PARENT_COLORS: Record<string, string> = {
  "餐饮": "#FF7A45",
  "交通": "#3B82F6",
  "购物": "#EC4899",
  "居家": "#10B981",
  "人情": "#F59E0B",
  "医疗": "#EF4444",
  "娱乐": "#06B6D4",
  "学习": "#8B5CF6",
  "金融": "#14B8A6",
  "快递": "#64748B",
  "其他": "#94A3B8",
  food: "#FF7A45",
  traffic: "#3B82F6",
  shopping: "#EC4899",
  home: "#10B981",
  relationship: "#F59E0B",
  medical: "#EF4444",
  entertainment: "#06B6D4",
  study: "#8B5CF6",
  finance: "#14B8A6",
  express: "#64748B",
  other: "#94A3B8",
};

const PARENT_ICONS: Record<string, string> = {
  "餐饮": "餐",
  "交通": "交",
  "购物": "购",
  "居家": "居",
  "人情": "人",
  "医疗": "医",
  "娱乐": "娱",
  "学习": "学",
  "金融": "金",
  "快递": "递",
  "其他": "其",
  food: "餐",
  traffic: "交",
  shopping: "购",
  home: "居",
  relationship: "人",
  medical: "医",
  entertainment: "娱",
  study: "学",
  finance: "金",
  express: "递",
  other: "其",
};

export function categoryColor(name: string | null | undefined): string {
  return PARENT_COLORS[String(name || "")] || "#94A3B8";
}

export function categoryIconChar(name: string | null | undefined): string {
  return PARENT_ICONS[String(name || "")] || "其";
}
