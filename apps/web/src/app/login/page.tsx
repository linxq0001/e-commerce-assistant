import { ControlPlaneLoginForm } from "@/components/control-plane-login-form";
import { sanitizeReturnTo } from "@/lib/control-plane-auth";

export const dynamic = "force-dynamic";

export default async function ControlPlaneLoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ next?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ next?: string }>({}));
  const nextPath = sanitizeReturnTo(params.next);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-canvas)] px-4">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-7 shadow-[var(--shadow-panel)]">
        <div className="mb-6 flex items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--accent-primary)] text-sm font-bold text-white shadow-xs">
            商
          </span>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
              电商商品助手
            </h1>
            <p className="text-xs text-[var(--text-muted)]">
              控制面访问验证 · 凭证将以 HttpOnly Cookie 保存 30 天
            </p>
          </div>
        </div>

        <ControlPlaneLoginForm nextPath={nextPath} />
      </div>
    </div>
  );
}
