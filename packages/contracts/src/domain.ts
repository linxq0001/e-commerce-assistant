import { z } from "zod";

export const sourcePlatforms = ["1688", "aliexpress", "shein"] as const;
export const sourcePlatformSchema = z.enum(sourcePlatforms);
export type SourcePlatform = z.infer<typeof sourcePlatformSchema>;

export const targetPlatforms = ["shein"] as const;
export const targetPlatformSchema = z.enum(targetPlatforms);
export type TargetPlatform = z.infer<typeof targetPlatformSchema>;

export const standardCategoryRoots = ["women_shoes", "women_apparel", "women_bags", "women_brooches"] as const;
export const standardCategoryRootSchema = z.enum(standardCategoryRoots);
export type StandardCategoryRoot = z.infer<typeof standardCategoryRootSchema>;

export const storeBrowserProviders = ["cloakbrowser", "ziniao"] as const;
export const storeBrowserProviderSchema = z.enum(storeBrowserProviders);
export type StoreBrowserProvider = z.infer<typeof storeBrowserProviderSchema>;
