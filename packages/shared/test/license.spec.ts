import { describe, expect, it } from 'vitest';
import {
  computeLicenseRefundQuote,
  computeRefundQuoteForOrder,
  licenseState,
  MAX_LICENSE_GRANT_DAYS,
  type LicenseGrant,
} from '../src/index.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
/** T0 后第 n 天的 ISO 时刻 */
const d = (n: number) => new Date(T0 + n * DAY).toISOString();

function grant(id: string, grantedAt: string, days: number, extra: Partial<LicenseGrant> = {}): LicenseGrant {
  return { id, userId: 'u1', days, grantedAt, source: 'order', ...extra };
}

describe('licenseState 授权重放（授予序列 → 到期时间，唯一正确算法）', () => {
  it('无授权 → 未开通', () => {
    const s = licenseState([], d(10));
    expect(s.active).toBe(false);
    expect(s.expiresAt).toBeUndefined();
    expect(s.daysLeft).toBe(0);
  });

  it('单笔：到期 = 授予时间 + 天数', () => {
    const s = licenseState([grant('a', d(0), 30)], d(10));
    expect(s.active).toBe(true);
    expect(s.expiresAt).toBe(d(30));
    expect(s.daysLeft).toBe(20);
    expect(s.grantId).toBe('a');
  });

  it('单笔已过期 → active:false、daysLeft 归零（到期时间仍如实给出）', () => {
    const s = licenseState([grant('a', d(0), 30)], d(40));
    expect(s.active).toBe(false);
    expect(s.expiresAt).toBe(d(30));
    expect(s.daysLeft).toBe(0);
    expect(s.grantId).toBeUndefined();
  });

  it('未过期时再买 = 顺延叠加（不是覆盖）', () => {
    const s = licenseState([grant('a', d(0), 30), grant('b', d(1), 90)], d(2));
    expect(s.expiresAt).toBe(d(120));
    expect(s.daysLeft).toBe(118);
  });

  it('已过期后再买 = 从当天重启（不补回中断的空档）', () => {
    const s = licenseState([grant('a', d(0), 30), grant('b', d(100), 10)], d(101));
    expect(s.expiresAt).toBe(d(110));
    expect(s.active).toBe(true);
    // 在空档期（第一段已结束、第二段尚未授予）判定为未开通
    expect(licenseState([grant('a', d(0), 30), grant('b', d(100), 10)], d(50)).active).toBe(false);
  });

  it('仪表盘分母：叠加购买时链连着 —— 起点是**链首**，不是最后那一笔', () => {
    const s = licenseState([grant('a', d(0), 30), grant('b', d(1), 90)], d(2));
    expect(s.periodStart).toBe(d(0));
    // 分母 = 整条链的长度（30+90），不是 b 自己的 90
    expect((Date.parse(s.expiresAt!) - Date.parse(s.periodStart!)) / DAY).toBe(120);
    // 剩余天数与分母同源：剩 118 / 共 120
    expect(s.daysLeft).toBe(118);
  });

  it('仪表盘分母：断档后再买 = 新链的起点（否则分母把中断的空档也算进去，进度条永远填不满）', () => {
    const s = licenseState([grant('a', d(0), 30), grant('b', d(100), 10)], d(101));
    expect(s.periodStart).toBe(d(100));
    expect((Date.parse(s.expiresAt!) - Date.parse(s.periodStart!)) / DAY).toBe(10);
  });

  it('人工扣减**不打断链**：起点仍是链首，只是终点前移', () => {
    const s = licenseState([grant('a', d(0), 30), grant('b', d(20), -10)], d(15));
    expect(s.periodStart).toBe(d(0));
    expect(s.expiresAt).toBe(d(20));
  });

  it('撤销回归：退掉中间一单必须重放剩余序列，而不是取剩余快照的 max', () => {
    // T0 买 1 月（至 T0+30）→ T0+1 再买 3 月（叠加至 T0+120）
    const grants = [grant('a', d(0), 30), grant('b', d(1), 90)];
    expect(licenseState(grants, d(2)).expiresAt).toBe(d(120));
    // 撤销第 1 单后：第 2 单的叠加基准（授予当时的到期时间）不复存在，只能从自身授予时间起算
    const afterRefund = grants.map((g) => (g.id === 'a' ? { ...g, revokedAt: d(3) } : g));
    expect(licenseState(afterRefund, d(2)).expiresAt).toBe(d(91));
    // 反例守卫：绝不能退化成「剩余快照取 max」= d(120)，那等于白送 29 天
    expect(licenseState(afterRefund, d(2)).expiresAt).not.toBe(d(120));
  });

  it('撤销全部 → 回到未开通', () => {
    const grants = [grant('a', d(0), 30, { revokedAt: d(1) }), grant('b', d(1), 90, { revokedAt: d(2) })];
    const s = licenseState(grants, d(5));
    expect(s.active).toBe(false);
    expect(s.expiresAt).toBeUndefined();
  });

  it('乱序授予（admin 补录一笔更早的）→ 按 grantedAt 排序后结果稳定', () => {
    const sorted = licenseState([grant('a', d(0), 30), grant('b', d(1), 90)], d(2));
    const shuffled = licenseState([grant('b', d(1), 90), grant('a', d(0), 30)], d(2));
    expect(shuffled.expiresAt).toBe(sorted.expiresAt);
    expect(shuffled.expiresAt).toBe(d(120));
  });

  it('前一笔很长时，正在消耗的是它（grantId 指向覆盖 now 的那一笔）', () => {
    const s = licenseState([grant('a', d(0), 365), grant('b', d(10), 10)], d(100));
    expect(s.active).toBe(true);
    expect(s.grantId).toBe('a');
    expect(s.expiresAt).toBe(d(375));
  });

  it('非法数据（天数为 0 / 时间不可解析）不参与重放', () => {
    const s = licenseState([grant('a', d(0), 0), { ...grant('b', 'not-a-date', 30) }], d(1));
    expect(s.active).toBe(false);
  });

  it('天数超出上限不参与重放（否则 toISOString 会 RangeError）', () => {
    expect(licenseState([grant('a', d(0), MAX_LICENSE_GRANT_DAYS + 1)], d(1)).active).toBe(false);
    expect(licenseState([grant('a', d(0), -MAX_LICENSE_GRANT_DAYS - 1)], d(1)).active).toBe(false);
    // 恰好在上限上仍按正常一笔处理
    expect(licenseState([grant('a', d(0), MAX_LICENSE_GRANT_DAYS)], d(1)).active).toBe(true);
  });
});

describe('人工扣减（负天数）', () => {
  it('扣减 = 到期时间前移，剩余天数随之减少', () => {
    const s = licenseState([grant('a', d(0), 30), grant('b', d(20), -10)], d(15));
    expect(s.active).toBe(true);
    expect(s.expiresAt).toBe(d(20));
    expect(s.daysLeft).toBe(5);
  });

  it('超额扣减 → 扣到 0 即已过期，到期时间就是扣减时刻（不早于本笔授予）', () => {
    const s = licenseState([grant('b', d(10), -100)], d(20));
    expect(s.active).toBe(false);
    expect(s.daysLeft).toBe(0);
    expect(s.expiresAt).toBe(d(10));
  });

  it('对已过期账号扣减不会把到期时间反而往后推（绝不上限夹子回归）', () => {
    // 没有上限夹子时：b 的起点被拉到 cursor(d5) 之前……实际会算出 d100，把三个月前就过期的账号「续」到今天
    const s = licenseState([grant('a', d(0), 5), grant('b', d(100), -3)], d(101));
    expect(s.expiresAt).toBe(d(5));
    expect(s.active).toBe(false);
  });

  it('扣减把游标拉回后，后来的正段与更早的正段重叠 → grantId 取真正覆盖 now 的那段', () => {
    // a 覆盖 d0–d365，b 在 d10 扣掉 100 天（把到期限到 d265），c 在 d20 再买 200 天（d265–d465）
    const s = licenseState([grant('a', d(0), 365), grant('b', d(10), -100), grant('c', d(20), 200)], d(300));
    expect(s.active).toBe(true);
    expect(s.grantId).toBe('c');
    expect(s.expiresAt).toBe(d(465));
    expect(s.daysLeft).toBe(165);
  });

  it('不变式：active 时剩余天数恒 ≥ 1（扣减造成的「有效但剩 0 天」不会出现）', () => {
    // a 很长且仍覆盖 now，b 扣减把到期日拉到 now 之前——旧写法会给出 active:true + daysLeft:0，
    // 三端会显示「授权有效 · 剩 0 天」，LLM 网关会据此放行已过期账号
    const s = licenseState([grant('a', d(0), 365), grant('b', d(300), -100)], d(310));
    expect(s.active).toBe(false);
    expect(s.daysLeft).toBe(0);
    expect(s.grantId).toBeUndefined();
  });
});

describe('卡密核销发放的 grant（source=card，无 orderId）', () => {
  /** 卡密核销：主键 card:<cardId>，没有本站订单，只有来源卡 */
  const cardGrant = (cardId: string, grantedAt: string, days: number, extra: Partial<LicenseGrant> = {}) =>
    ({ id: `card:${cardId}`, userId: 'u1', days, grantedAt, source: 'card' as const, cardId, ...extra });

  it('单张时长卡即可开通授权（不依赖 orderId）', () => {
    const s = licenseState([cardGrant('c1', d(0), 30)], d(10));
    expect(s.active).toBe(true);
    expect(s.expiresAt).toBe(d(30));
    expect(s.grantId).toBe('card:c1');
  });

  it('卡密与订单授予混排时一并参与重放（卡是独立来源，叠加不覆盖）', () => {
    const s = licenseState([grant('order:o1', d(0), 30, { orderId: 'o1' }), cardGrant('c1', d(1), 30)], d(2));
    expect(s.expiresAt).toBe(d(60));
    expect(s.daysLeft).toBe(58);
  });

  it('撤销卡密来源的 grant（作废/回收）→ 精确扣掉它那段，重放剩余序列', () => {
    const grants = [grant('order:o1', d(0), 30, { orderId: 'o1' }), cardGrant('c1', d(1), 30)];
    expect(licenseState(grants, d(2)).expiresAt).toBe(d(60));
    const afterRevoke = grants.map((g) => (g.id === 'card:c1' ? { ...g, revokedAt: d(3) } : g));
    expect(licenseState(afterRevoke, d(2)).expiresAt).toBe(d(30));
    // 反例守卫：不能退化成「剩余快照取 max」，那会把卡的 30 天白留在到期日里
    expect(licenseState(afterRevoke, d(2)).expiresAt).not.toBe(d(60));
  });

  it('全部来源都被撤销 → 回到未开通', () => {
    const s = licenseState([cardGrant('c1', d(0), 30, { revokedAt: d(1) })], d(5));
    expect(s.active).toBe(false);
    expect(s.expiresAt).toBeUndefined();
  });
});

describe('computeLicenseRefundQuote 时长套餐退款试算（与积分口径独立）', () => {
  const base = { amountCents: 1500, refundedAmount: 0, cooldownDays: 7, mode: { kind: 'admin' } as const };

  it('冷却期内且未使用 AI → 全额退（不扣积分）', () => {
    const q = computeLicenseRefundQuote({ ...base, grantedAt: d(0), now: d(3) });
    expect(q).toEqual({ money: 1500, points: 0, already: false, poolValueCents: 1500 });
  });

  it('冷却期边界：恰好第 7 天可退，超过则不可退', () => {
    expect(computeLicenseRefundQuote({ ...base, grantedAt: d(0), now: d(7) }).money).toBe(1500);
    const late = computeLicenseRefundQuote({ ...base, grantedAt: d(0), now: d(7.001) });
    expect(late.money).toBe(0);
    expect(late.reason).toBe('cooldown_expired');
  });

  it('已使用过 AI → 不退，原因是 used（依据 grant 的 firstUsedAt，不是调用统计）', () => {
    const q = computeLicenseRefundQuote({ ...base, grantedAt: d(0), firstUsedAt: d(1), now: d(3) });
    expect(q.already).toBe(true);
    expect(q.reason).toBe('used');
  });

  it('已撤销 / 找不到 grant → 各自的原因', () => {
    expect(computeLicenseRefundQuote({ ...base, grantedAt: d(0), revokedAt: d(1), now: d(3) }).reason).toBe('revoked');
    expect(computeLicenseRefundQuote({ ...base, now: d(3) }).reason).toBe('grant_missing');
  });

  it('已退过 → already + refunded，不会二次退款', () => {
    const q = computeLicenseRefundQuote({ ...base, refundedAmount: 1500, grantedAt: d(0), now: d(3) });
    expect(q.money).toBe(0);
    expect(q.reason).toBe('refunded');
  });

  it('online 模式不做资格判定（钱已在外侧动过），只如实记账', () => {
    const q = computeLicenseRefundQuote({
      ...base,
      grantedAt: d(0),
      firstUsedAt: d(1),
      now: d(3),
      mode: { kind: 'online', cumulative: 1500 },
    });
    expect(q.money).toBe(1500);
    expect(q.points).toBe(0);
    expect(q.reason).toBeUndefined();
  });
});

describe('computeRefundQuoteForOrder 分派器', () => {
  const common = { amountCents: 2000, refundedAmount: 0, balance: 2000, mode: { kind: 'admin' } as const };

  it('缺省 kind 走积分口径（存量订单零迁移）', () => {
    const q = computeRefundQuoteForOrder({ ...common, orderPoints: 2000 });
    expect(q).toEqual({ money: 2000, points: 2000, already: false, poolValueCents: 2000 });
  });

  it('kind=license 走时长口径，不因 orderPoints=0 而误判为「无可退」', () => {
    const q = computeRefundQuoteForOrder({
      ...common,
      kind: 'license',
      orderPoints: 0,
      grant: { grantedAt: d(0) },
      now: d(1),
    });
    expect(q.money).toBe(2000);
    expect(q.points).toBe(0);
  });

  it('时长订单缺 grant 数据时保守判为不可退（不会误放行）', () => {
    const q = computeRefundQuoteForOrder({ ...common, kind: 'license', orderPoints: 0 });
    expect(q.money).toBe(0);
    expect(q.reason).toBe('grant_missing');
  });
});
