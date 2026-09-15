export type UploadRunResult<T> =
  | { status: "completed"; value: T }
  | { status: "busy"; code: "upload_busy" | "upload_authorization_pending"; detail: string };

export interface UploadRunInput<T> {
  storeId: string;
  /** 商家确认上传授权时传入：即使授权闸门开着也允许进入互斥区。 */
  confirmAuthorization?: boolean;
  action: () => Promise<T>;
}

export interface UploadAuthorizationGate {
  storeId: string;
  challengeId: string;
  expiresAt: string;
}

export interface UploadCoordinatorOptions {
  now?: () => Date;
}

export interface UploadCoordinator {
  /**
   * 进入机器级上传互斥区并执行一次实际上传调用。
   * 拿不到互斥锁、或授权闸门未决时立即返回 busy，绝不排队占用店铺通道。
   */
  run<T>(input: UploadRunInput<T>): Promise<UploadRunResult<T>>;
  /** 打开授权闸门：在商家确认前，其他上传调用必须立即得到等待结果。 */
  openAuthorizationGate(gate: UploadAuthorizationGate): void;
  closeAuthorizationGate(challengeId: string): void;
}

/**
 * macOS 文件授权弹窗和本地文件对话框是机器级资源：允许不同店铺的表单步骤并行，
 * 但同一时刻只允许一次真正的上传调用。授权闸门与互斥锁是两个概念：
 * 闸门只是让后续上传调用立刻得到可重试的等待结果，不占用互斥锁或店铺通道。
 */
export function createUploadCoordinator(options: UploadCoordinatorOptions = {}): UploadCoordinator {
  const now = options.now ?? (() => new Date());
  let holder: string | undefined;
  let gate: UploadAuthorizationGate | undefined;
  const clearExpiredGate = () => {
    if (gate && Date.parse(gate.expiresAt) <= now().getTime()) gate = undefined;
  };
  return {
    async run<T>(input: UploadRunInput<T>): Promise<UploadRunResult<T>> {
      clearExpiredGate();
      if (input.confirmAuthorization) {
        if (holder) return busy(holder, "upload_busy");
        holder = input.storeId;
        try {
          return { status: "completed", value: await input.action() };
        } finally {
          holder = undefined;
        }
      }
      if (gate) return busy(gate.storeId, "upload_authorization_pending");
      if (holder) return busy(holder, "upload_busy");
      holder = input.storeId;
      try {
        return { status: "completed", value: await input.action() };
      } finally {
        // 上传调用一旦返回（成功或抛错）就必须立刻释放互斥锁：
        // 等待人工授权的时间不能由互斥锁承担。
        holder = undefined;
      }
    },
    openAuthorizationGate(nextGate) {
      clearExpiredGate();
      gate = nextGate;
    },
    closeAuthorizationGate(challengeId) {
      if (gate?.challengeId === challengeId) gate = undefined;
    },
  };
}

function busy<T>(storeId: string, code: "upload_busy" | "upload_authorization_pending"): UploadRunResult<T> {
  return {
    status: "busy",
    code,
    detail: code === "upload_authorization_pending"
      ? `店铺 ${storeId} 正在等待上传授权确认。`
      : `店铺 ${storeId} 正在执行另一次上传。`,
  };
}
