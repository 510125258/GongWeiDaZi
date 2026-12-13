import { describe, expect, it } from 'vitest';
import { LLM_FEATURES, FEATURE_LABELS, FEATURE_COLORS, DEFAULT_LLM_ASSIGNMENT, DEFAULT_LLM_MODELS, MODEL_TIER_NAMES, computeRefundQuote } from '../src/index.js';

describe('shared 功能清单', () => {
  it('LLM_FEATURES = 三档（agent/vision/image），不含已下线功能', () => {
    // 三档就是 MODEL_TIER_NAMES 本人：改名只该有一处（`图片识别 → 视觉识别` 那次曾在这里漏掉，
    // 于是 LLM_FEATURES 与 FEATURE_LABELS 跟着漂）
    expect(LLM_FEATURES).toEqual(MODEL_TIER_NAMES);
    expect(LLM_FEATURES).toEqual({
      agent: '智能处理',
      vision: '视觉识别',
      image: '图片生成',
    });
    expect(LLM_FEATURES.script).toBeUndefined();
    expect(LLM_FEATURES.plan).toBeUndefined();
    expect(LLM_FEATURES.optimize).toBeUndefined();
  });

  it('FEATURE_LABELS 以 LLM_FEATURES 为准并映射历史 key', () => {
    expect(FEATURE_LABELS).toMatchObject(LLM_FEATURES);
    expect(FEATURE_LABELS['media.convert']).toBe(LLM_FEATURES.vision);
  });

  it('每个计费功能都有展示色（否则积分流水那一栏渲染成没有颜色的 Tag）', () => {
    // 三档都会出现在流水里：网关按 feature 记账（llm.controller 的 agent/vision/image 三条路）
    for (const key of Object.keys(LLM_FEATURES)) {
      expect(FEATURE_COLORS[key]).toBeTruthy();
    }
  });

  it('出厂默认档：agent/vision 有默认，image 出厂不配（管理员在模型配置里加；缺档走提示词那套，不做替换）', () => {
    expect(DEFAULT_LLM_ASSIGNMENT.agent).toBeTruthy();
    expect(DEFAULT_LLM_ASSIGNMENT.vision).toBeTruthy();
    expect(DEFAULT_LLM_ASSIGNMENT.image).toBeUndefined();
    // 真正要守的是这条：默认档指向的模型必须在出厂清单里，否则新装即指向一个不存在的档
    for (const id of Object.values(DEFAULT_LLM_ASSIGNMENT)) {
      expect(DEFAULT_LLM_MODELS.some((m) => m.id === id)).toBe(true);
    }
  });
});

describe('computeRefundQuote 退款试算（服务端执行与 admin/C 端展示的唯一实现）', () => {
  // 基准：$20 订单 / 2000 积分，用户余额 2000（未消费）
  const base = { amountCents: 2000, orderPoints: 2000, balance: 2000, refundedAmount: 0 };

  it('全额未消费：现金全退、按本单比例扣回全部积分', () => {
    const q = computeRefundQuote({ ...base, mode: { kind: 'admin' } });
    expect(q).toEqual({ money: 2000, points: 2000, already: false, poolValueCents: 2000 });
  });

  it('已消费一半：只退未消费价值，已消费部分不退现金', () => {
    const q = computeRefundQuote({ ...base, balance: 1000, mode: { kind: 'admin' } });
    expect(q.money).toBe(1000);
    expect(q.points).toBe(1000);
    expect(q.poolValueCents).toBe(1000);
    expect(q.already).toBe(false);
  });

  it('部分退后再退：现金退到「剩余未退」与「池子价值」的较小值', () => {
    // 已退 800，剩余未退 1200；余额 1000 → 池子价值 1000 → 再退 1000
    const q = computeRefundQuote({ ...base, balance: 1000, refundedAmount: 800, mode: { kind: 'admin' } });
    expect(q.money).toBe(1000);
    expect(q.points).toBe(1000);
  });

  it('online 累计锚点重放（Dodo 累计未增）：already、不重复退不重复扣', () => {
    const q = computeRefundQuote({ ...base, refundedAmount: 800, mode: { kind: 'online', cumulative: 800 } });
    expect(q).toEqual({ money: 0, points: 0, already: true, poolValueCents: 2000 });
  });

  it('online 累计增量：delta = 累计 - 已退', () => {
    const q = computeRefundQuote({ ...base, balance: 1000, refundedAmount: 500, mode: { kind: 'online', cumulative: 800 } });
    expect(q.money).toBe(300);
    expect(q.points).toBe(300);
  });

  it('online 累计超过订单面额：被 min(amount) 夹紧，不会超退', () => {
    const q = computeRefundQuote({ ...base, mode: { kind: 'online', cumulative: 9999 } });
    expect(q.money).toBe(2000);
    expect(q.points).toBe(2000);
  });

  it('orderPoints=0（无积分订单）：无可退价值、already', () => {
    const q = computeRefundQuote({ ...base, orderPoints: 0, mode: { kind: 'admin' } });
    expect(q).toEqual({ money: 0, points: 0, already: true, poolValueCents: 0 });
  });

  it('余额已耗尽：池子价值 0 → already', () => {
    const q = computeRefundQuote({ ...base, balance: 0, mode: { kind: 'admin' } });
    expect(q.money).toBe(0);
    expect(q.already).toBe(true);
  });

  it('扣分不封顶余额：仅取整残差可让余额微负（本题 1 → -1，不产生大额挂债）', () => {
    const q = computeRefundQuote({ amountCents: 100, orderPoints: 200, balance: 1, refundedAmount: 0, mode: { kind: 'admin' } });
    expect(q.poolValueCents).toBe(1); // round(100*1/200) = round(0.5) = 1
    expect(q.money).toBe(1);
    expect(q.points).toBe(2); // round(200*1/100) = 2 → 余额 1 → -1
  });

  it('入参兜底：负/NaN 面额与已退金额被规整，不污染结果', () => {
    const q = computeRefundQuote({ amountCents: -5, orderPoints: 100, balance: 100, refundedAmount: Number.NaN, mode: { kind: 'admin' } });
    expect(q.money).toBe(0);
    expect(q.points).toBe(0);
    expect(q.already).toBe(true);
  });
});
