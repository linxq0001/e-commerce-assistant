/**
 * 草稿章节按 SHEIN 发布表单的实现规格排列（docs/design/shein-us-women-shoes-publishing-form.md §3）：
 * 基础信息 → 商品属性 → 规格信息 → 媒体信息 → 售价与库存 → 包装信息，来源证据作为核对用的附加章节。
 * 供应及销售信息、站点信息不在这张页面重复编辑。
 *
 * 页面导航与客户端表单共用同一份定义，所以放在客户端模块之外。
 */
export const draftSections = [
  { id: "basic", label: "基础信息" },
  { id: "attributes", label: "商品属性" },
  { id: "specs", label: "规格信息" },
  { id: "media", label: "媒体信息" },
  { id: "pricing", label: "售价与库存" },
  { id: "package", label: "包装信息" },
  { id: "source", label: "来源证据" },
] as const;
