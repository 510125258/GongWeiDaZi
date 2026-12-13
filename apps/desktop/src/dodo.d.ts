// Dodo Inline/Overlay Checkout 全局类型声明（官方 dodopayments-checkout，UMD 全局 DodoPaymentsCheckout）
// 经 cdn.jsdelivr.net 加载（国内可达）。SDK 只发 UI 事件（event_type），无支付成功事件——支付结果由服务端 webhook 入账。
// Inline 帧内不渲染商品名/金额：官方 inline 指南要求商家自建 Order Summary，金额用 checkout.breakdown 事件同步。

/** checkout.breakdown 事件负载（金额单位：分） */
interface DodoBreakdownData {
  subTotal?: number
  discount?: number
  tax?: number
  total?: number
  currency?: string
  finalTotal?: number
  finalTotalCurrency?: string
}

interface DodoCheckoutEvent {
  /** 事件类型（checkout.opened / form_ready / breakdown / closed / error / link_expired / ...） */
  event_type: string
  data?: {
    /** breakdown 事件的消息负载 */
    message?: DodoBreakdownData
    redirect_to?: string
    [key: string]: unknown
  }
}

interface DodoPaymentsOverlay {
  Initialize(opts: {
    mode: 'test' | 'live'
    displayType?: 'overlay' | 'inline'
    onEvent?: (event: DodoCheckoutEvent) => void
  }): unknown
  Checkout: {
    open(opts: { checkoutUrl: string; elementId?: string; options?: { manualRedirect?: boolean; showTimer?: boolean } }): unknown
    close(): unknown
    isOpen(): boolean
  }
}

interface DodoPaymentsGlobal {
  DodoPayments: DodoPaymentsOverlay
}

interface Window {
  DodoPaymentsCheckout?: DodoPaymentsGlobal
}
