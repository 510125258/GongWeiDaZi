import { describe, expect, it } from 'vitest';
import { blankModel, geometryOfPage } from './i-canvas-doc';
import { columnsOf } from './i-canvas-geometry';

describe('奇偶页镜像（2026-10-19 试卷各种对齐）', () => {
  const model = () => {
    const m = blankModel({ paper: 'A4', flow: true });
    return {
      ...m,
      setup: {
        ...m.setup,
        mirrorMargins: true,
        margin: { top: 40, bottom: 40, left: 56, right: 20 },
        cols: 2,
      },
    };
  };

  it('奇数页用原边距，偶数页左右对调', () => {
    const m = model();
    expect(geometryOfPage(m, 0).margin).toMatchObject({ left: 56, right: 20 });
    expect(geometryOfPage(m, 1).margin).toMatchObject({ left: 20, right: 56 });
  });

  it('分栏的左缘也跟着镜像', () => {
    const m = model();
    expect(columnsOf(m.setup, 0)?.left).toBe(56);
    expect(columnsOf(m.setup, 1)?.left).toBe(20);
  });
});
