import { join } from "node:path";

/**
 * 商品媒体的单一根目录。配置 PRODUCT_MEDIA_DIR 后，采集图片/视频和发布侧生成的方块图、
 * 色块图、店铺上传图都落在它下面；整个目录可以直接搬到云盘或移动硬盘，只需改这一个地址。
 * 未配置时沿用各服务自己的数据目录（浏览器 Profile、暂存等运行状态仍留在数据目录里）。
 */
export function productMediaDir(dataDir: string, subdirectory?: string): string {
  const root = process.env.PRODUCT_MEDIA_DIR?.trim();
  if (!root) return dataDir;
  return subdirectory ? join(root, subdirectory) : join(root);
}
