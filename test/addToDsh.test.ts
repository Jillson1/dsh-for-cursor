// test/addToDsh.test.ts — Add to DSH 命令的纯逻辑单元测试
// 覆盖 selectionRangeText 的行号拼接规则（1-based）与 dispatch 的注入目标选择。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectionRangeText, dispatch, type AddToDshTargets, type ComposerInjector } from '../src/addToDsh';

/** 最小 TextDocument 桩（selectionRangeText 只用 uri.fsPath） */
function doc(path: string): { uri: { fsPath: string } } {
  return { uri: { fsPath: path } };
}

/** 构造一个 0-based 选区桩 */
function sel(startLine: number, endLine: number): { start: { line: number }; end: { line: number } } {
  return { start: { line: startLine }, end: { line: endLine } };
}

/** 构造一个可配行为的注入目标桩 */
function inj(ok: boolean, called?: () => void): ComposerInjector {
  return {
    injectComposer: (text: string) => {
      called?.();
      return ok;
    },
  };
}

/** 用注入替身构造 targets（按顺序注入，行为可配） */
function targets(oks: boolean[]): AddToDshTargets {
  return { injectors: oks.map((ok) => inj(ok)) };
}

test('selectionRangeText 单行选区 → @路径（无行号）', () => {
  const text = selectionRangeText(doc('C:\\proj\\a.ts') as never, sel(4, 4) as never);
  assert.equal(text, '@C:\\proj\\a.ts');
});

test('selectionRangeText 多行选区 → @路径:起始-结束（1-based）', () => {
  // 0-based 行 149..155 → 1-based 150..156
  const text = selectionRangeText(doc('C:\\proj\\PagePreviewOverlay.vue') as never, sel(149, 155) as never);
  assert.equal(text, '@C:\\proj\\PagePreviewOverlay.vue:150-156');
});

test('selectionRangeText 反向选区（光标在上）仍取最小-最大', () => {
  // 0-based 155..149 → 1-based 150..156（与正向一致）
  const text = selectionRangeText(doc('C:\\proj\\b.ts') as never, sel(155, 149) as never);
  assert.equal(text, '@C:\\proj\\b.ts:150-156');
});

test('dispatch 首个目标可见 → 只投递它并返回 true', () => {
  let firstCalled = false;
  let secondCalled = false;
  const ok = dispatch(
    { injectors: [inj(true, () => { firstCalled = true; }), inj(false, () => { secondCalled = true; })] },
    '@x',
  );
  assert.equal(ok, true);
  assert.equal(firstCalled, true);
  assert.equal(secondCalled, false); // 首个已成功，不再尝试后续
});

test('dispatch 首个不可见、第二个可见 → 投递第二个', () => {
  let firstCalled = false;
  let secondCalled = false;
  const ok = dispatch(
    { injectors: [inj(false, () => { firstCalled = true; }), inj(true, () => { secondCalled = true; })] },
    '@x',
  );
  assert.equal(ok, true);
  assert.equal(firstCalled, true);
  assert.equal(secondCalled, true);
});

test('dispatch 全部不可见 → 返回 false（调用方提示未就绪）', () => {
  const ok = dispatch(targets([false, false]), '@x');
  assert.equal(ok, false);
});

test('dispatch editor 面板优先于侧边栏（注入目标顺序由调用方决定）', () => {
  // 模拟 editor 面板在前、侧边栏在后：editor 可见则只走 editor
  let editorCalled = false;
  let sidebarCalled = false;
  const ok = dispatch(
    {
      injectors: [
        inj(true, () => { editorCalled = true; }),
        inj(true, () => { sidebarCalled = true; }),
      ],
    },
    '@x',
  );
  assert.equal(ok, true);
  assert.equal(editorCalled, true);
  assert.equal(sidebarCalled, false);
});
