// b51 `mod-dots-remote-control-tool` 的纯模型守卫（`model/instanceTarget.ts`）。
//
// 这条判据的来源是 b48 评审 P2-1：`pages/ChatDetail.ets` 曾把 `hasTargetInstance` 写成
// 「地址非空」（`this.remoteUrl.length > 0`），而 `model/remoteCapability.ts` 把它定义成
// 「这个远程目标是否对应实例表里的一个真实实例」。本文件钉住替代它的真实解析：
//   - 两边都过 `normalizeRemoteUrl` 后**逐字相等**才算命中（协议归一、其余原样）；
//   - 恰好命中一行才给 id：0 行不命中、2 行以上命中都给空串（fail-closed，绝不挑一行）；
//   - 不做模糊匹配：不忽略端口 / 路径 / 尾斜杠，不比 host，不做子串。
//
// 输入是 `TargetRow`（只有 `id` + `url`），不是 `DsInstance`：实例行还带 `token?` 等字段，
// 页面用 `targetRowsOf()` 投影一次，于是页面状态里没有令牌可泄漏。IT-09 钉住这个投影。
//
// 前置（与其它纯逻辑单测同一口径：先编译 `model/**` + `common/**` 到 `tools/.build/`）：
//   node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
//   node --test apps/arkui-schedule/tools/test/instanceTarget.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, test } from 'node:test';

// tsc 的 `.build` 是「无扩展名相对 import」的 ESM（`instanceTarget.js` 会 import './remoteUrl'）：
// 与 `chatDemoAlign.test.mjs` / `remoteCapability.test.mjs` 同一套解析钩子。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error !== null && typeof error === 'object' &&
          error.code === 'ERR_MODULE_NOT_FOUND' &&
          specifier.startsWith('.') && !specifier.endsWith('.js')) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  }
});

const { resolveTargetInstance, targetRowsOf } = await import('../.build/model/instanceTarget.js');

// 归一规则只有一份：本文件的期望值也从它推出来，不在测试里另写一套「应该相等」的判断。
const { normalizeRemoteUrl } = await import('../.build/model/remoteUrl.js');

/** 模型源码：只允许一条相等判据，不允许出现子串 / 前缀 / 只比 host 这类放宽写法。 */
const MODEL = readFileSync(
  new URL('../../entry/src/main/ets/model/instanceTarget.ts', import.meta.url),
  'utf8'
);

/** 去掉注释后的可执行代码（注释里解释「不做模糊匹配」不算实现）。 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

const MODEL_CODE = stripComments(MODEL);

/** 目标行 = 解析的输入：**只有** id 与 url（与 `model/instanceTarget.TargetRow` 同形）。 */
function row(id, url) {
  return { id: id, url: url };
}

/** 一条真实形状的实例行（`DsInstance`），只用于 IT-09 的投影守卫。 */
function dsInstance(overrides) {
  const base = {
    id: 'inst-00000000000000aa',
    name: '书房那台',
    url: 'http://192.168.1.6:3080',
    mode: 'lan',
    token: 'SENTINEL-TOKEN-VALUE',
    lastSeen: 1730000000000,
    reachable: 'ok',
    capabilities: { webUI: true, rpc: false, chatExport: false, lease: false, sessionCreate: false }
  };
  return Object.assign(base, overrides === undefined ? {} : overrides);
}

const ID_A = 'inst-00000000000000aa';
const ID_B = 'inst-00000000000000bb';
const ID_C = 'inst-00000000000000cc';
const ID_D = 'inst-00000000000000dd';

const ROW_A = row(ID_A, 'http://192.168.1.6:3080');
const ROW_B = row(ID_B, 'http://192.168.1.6:3081');

describe('IT. 目标实例解析 model/instanceTarget：归一后逐字相等、恰好一行才回答', () => {
  test('IT-01 0 行命中 ⇒ 空串（解析不到就是「不知道」，不是「随便挑一个」）', () => {
    assert.equal(resolveTargetInstance('http://10.0.0.9:3080', [ROW_A, ROW_B]), '',
      '地址不在实例表里时必须返回空串');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', []), '',
      '空实例表必须返回空串（还没有配对过任何实例）');
  });

  test('IT-02 恰好一行命中 ⇒ 那个实例的 id', () => {
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [ROW_A, ROW_B]), ID_A,
      '唯一命中必须给出该行的 id');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3081', [ROW_A, ROW_B]), ID_B,
      '换一个地址必须命中另一行（不是永远返回第一行）');
  });

  test('IT-03 2 行以上命中 ⇒ 空串（歧义是拒绝回答，不是按顺序挑一个）', () => {
    // 两条不同的实例行指向同一个归一地址：实例表自己没回答「是哪一台」。
    const twin = row(ID_D, 'http://192.168.1.6:3080');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [ROW_A, twin]), '',
      '两行命中同一地址时必须拒绝回答（授权会按错误的实例取用）');
    // 命中数量靠「归一后相等」计，不靠 id 去重：三条也仍然是歧义。
    const triple = [ROW_A, ROW_B, twin, row(ID_C, 'http://192.168.1.6:3080')];
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', triple), '',
      '三行命中同样是歧义');
    // 歧义不影响别的地址：同一张表里另一台仍能唯一解析。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3081', triple), ID_B,
      '别的地址的唯一性不受影响（歧义只针对那一个地址）');
  });

  test('IT-04 归一规则照 normalizeRemoteUrl：补协议、协议小写、host / 路径 / query / 尾斜杠原样', () => {
    // 补 http://：设置里存的是裸 host:port 也要能命中（与实例行同一份归一规则）。
    assert.equal(resolveTargetInstance('192.168.1.6:3080', [ROW_A]), ID_A,
      '缺协议的地址必须先补 http:// 再比较');
    // 协议大小写不敏感（归一时统一成小写），host 的大小写不被归一（见下一条）。
    assert.equal(resolveTargetInstance('HTTP://192.168.1.6:3080', [ROW_A]), ID_A,
      '协议大小写不同必须命中（normalizeRemoteUrl 把协议归一成小写）');
    assert.equal(
      normalizeRemoteUrl('HTTP://192.168.1.6:3080').url,
      normalizeRemoteUrl(ROW_A.url).url,
      '前提复述：两边的归一结果逐字相同'
    );
    // host 大小写**不**归一：`normalizeRemoteUrl` 只动协议，所以这里也不该「猜」它们相同。
    assert.equal(resolveTargetInstance('http://HOST.example:3080', [row(ID_C, 'http://host.example:3080')]), '',
      'host 大小写不同不算同一个目标（归一规则没有小写 host，本函数也不额外放宽）');
    // 尾斜杠是路径的一部分：normalizeRemoteUrl 不增删末尾 `/`，所以两种写法是两个目标。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080/', [ROW_A]), '',
      '尾斜杠不同不算同一行（归一结果不同）');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [row(ID_C, 'http://192.168.1.6:3080/')]), '',
      '反过来同样不命中');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080/', [row(ID_C, 'http://192.168.1.6:3080/')]), ID_C,
      '两边都带尾斜杠才相等');
    // 路径不同就是不同入口。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080/ui', [ROW_A]), '',
      '路径不同不算同一行');
    assert.equal(
      resolveTargetInstance('http://192.168.1.6:3080/ui', [row(ID_C, 'http://192.168.1.6:3080/ui')]),
      ID_C,
      '路径逐字相同才命中'
    );
    // query 原样参与比较：带令牌的地址与不带令牌的地址不是同一个字符串。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080?token=x', [ROW_A]), '',
      'query 不同不算同一行（归一不删 query）');
    // 子串 / 前缀不是相等：短地址不得命中长地址那一行，反之亦然。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [row(ID_C, 'http://192.168.1.6:3080/ui')]), '',
      '不得用前缀匹配');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080/ui', [row(ID_C, 'http://192.168.1.6')]), '',
      '不得用「host 相同」匹配');
    // 同一台电脑换端口就是另一个服务：不得命中。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3082', [ROW_A, ROW_B]), '',
      '同 host 不同端口不得命中');
  });

  test('IT-05 目标行的地址为空 / 不可解析 ⇒ 永不匹配（不会被空串「命中」）', () => {
    const empty = row(ID_C, '');
    const bad = row(ID_D, 'ftp://192.168.1.6:3080');
    const noScheme = row('inst-00000000000000ee', 'not a url');
    // 设置侧地址为空 / 不可解析：直接没有目标实例（不是「和空实例行相等」）。
    assert.equal(resolveTargetInstance('', [empty, ROW_A]), '', '设置里没有地址 ⇒ 空串');
    assert.equal(resolveTargetInstance('   ', [empty, ROW_A]), '', '纯空白地址 ⇒ 空串');
    assert.equal(resolveTargetInstance('ftp://192.168.1.6:3080', [ROW_A]), '', '设置侧协议不合法 ⇒ 空串');
    // 目标行地址为空 / 不可解析：那一行不参与匹配，其它行照常。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [empty, bad, noScheme, ROW_A]), ID_A,
      '坏地址的目标行只是不命中，不影响其它行');
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [empty, bad, noScheme]), '',
      '只剩坏地址时仍然解析不到（绝不把空串当命中）');
  });

  test('IT-06 目标行没有 id ⇒ 不构成命中（证明不了是哪一行就别给答案）', () => {
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080', [row('', 'http://192.168.1.6:3080')]), '',
      '没有 id 的行不能作为解析结果');
    // 同表里另一行是完整行：仍然只算一处命中。
    assert.equal(
      resolveTargetInstance('http://192.168.1.6:3080', [row('', 'http://192.168.1.6:3080'), ROW_A]),
      ID_A,
      '没有 id 的行不计入命中数'
    );
  });

  test('IT-07 判据只有一条相等：可执行代码里没有子串 / 前缀 / 只比 host 的放宽写法', () => {
    for (const fuzzy of ['startsWith(', 'endsWith(', 'includes(', 'indexOf(', 'toLowerCase()', 'hostOf']) {
      assert.equal(MODEL_CODE.includes(fuzzy), false,
        `不得引入模糊匹配 ${fuzzy}（相似性不能冒充身份）`);
    }
    assert.equal(MODEL_CODE.includes('row.url !== target.url'), true,
      '命中判据必须是归一结果的整串相等');
    assert.equal(/return matched\.length === 1 \? matched\[0\] : '';/.test(MODEL_CODE), true,
      '只有恰好一处命中才给 id，其余一律空串');
  });

  test('IT-08 解析结果是实例表里的 id，不是地址（调用方只拿它去查授权）', () => {
    const id = resolveTargetInstance('http://192.168.1.6:3080', [ROW_A, ROW_B]);
    assert.equal(id, ID_A);
    assert.equal(id.includes('http://'), false, '返回值必须是实例 id，不能把地址当 id 传出去');
    assert.equal(id.startsWith('inst-'), true, '返回值形状必须是实例 id');
  });

  test('IT-09 目标行投影只留 id + url：令牌与其它实例字段结构上不存在，且不归一 / 不 trim', () => {
    const withToken = dsInstance();
    const rows = targetRowsOf([withToken]);
    assert.equal(rows.length, 1, '投影保持一行');
    // 键集合是封闭的：多一个键就是在页面状态里多带一份实例字段。
    assert.deepEqual(Object.keys(rows[0]).sort(), ['id', 'url'],
      '目标行只允许 id 与 url 两个键');
    // 令牌值绝不出现在投影结果里，连键名也不出现。
    const serialized = JSON.stringify(rows);
    assert.equal(serialized.includes('SENTINEL'), false,
      '投影结果里不得出现令牌值（页面状态里没有可泄漏的东西）');
    assert.equal(serialized.includes('token'), false, '投影结果里不得出现 token 键');
    assert.equal(rows[0].token === undefined, true, '目标行没有 token 字段');
    // 实例行的其它字段同样不进投影。
    for (const key of ['lastSeen', 'reachable', 'name', 'mode', 'capabilities']) {
      assert.equal(Object.prototype.hasOwnProperty.call(rows[0], key), false,
        `目标行不得带 ${key}（解析只需要 id 与 url）`);
    }
    // 投影**不**归一、**不** trim：相等判定只有 resolveTargetInstance 一处。
    const messy = dsInstance({ url: '  HTTP://192.168.1.6:3080/  ' });
    const projected = targetRowsOf([messy]);
    assert.equal(projected[0].url, '  HTTP://192.168.1.6:3080/  ',
      '投影必须逐字保留 url（归一 / trim 只能在解析函数里做一次）');
    assert.equal(projected[0].id, messy.id, 'id 逐字保留');
    // 但解析照样能用：因为归一发生在解析函数内部。
    assert.equal(resolveTargetInstance('http://192.168.1.6:3080/', projected), messy.id,
      '投影不归一也不影响解析（解析自己归一）');
    // 入参不被修改，返回的是新数组 / 新对象。
    assert.equal(withToken.token, 'SENTINEL-TOKEN-VALUE', '投影不得改动入参');
    const again = targetRowsOf([withToken]);
    assert.notEqual(again, rows, '每次投影返回新数组');
    assert.notEqual(again[0], rows[0], '每个目标行也是新对象');
  });
});
