import type { ReactNode } from 'react';
import { ConfigProvider } from 'antd';

// antd 双主题（原 @gongweidazi/ui，包已移除，内联到各端；web/client 用 brand，admin 用 admin）
export type ThemeVariant = 'brand' | 'admin';

export const THEMES: Record<ThemeVariant, Parameters<typeof ConfigProvider>[0]['theme']> = {
  brand: {
    token: {
      colorPrimary: '#1677ff',
      colorInfo: '#1677ff',
      borderRadius: 8,
      controlHeight: 36,
      fontSize: 14,
      colorBgLayout: '#f5f6fa',
      colorBorderSecondary: '#ebeef5',
    },
  },
  admin: {
    token: {
      colorPrimary: '#2f54eb',
      borderRadius: 4,
    },
  },
};

export function ThemeProvider({ variant, children }: { variant: ThemeVariant; children: ReactNode }) {
  return <ConfigProvider theme={THEMES[variant]}>{children}</ConfigProvider>;
}
