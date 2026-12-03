// 跨页云端 / dots 文案 parity 守卫（b24 cloud-copy）。只用 node: 内建模块，无新依赖。
// 为什么单列一份：旧守卫只钉「两面板只差名词」和「页面保留自己的时效承诺」，于是三处用户可见文案
// 会各自漂移——配置仓库被说成会自动产生会话、dots 被说成能发指令、详情页被说成接管本条会话。
// 这份守卫把 Designer 批准的四句逐字钉住，并把旧承诺在整片 pages/** 与四句里都列为绝迹形状。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, relToEts } from './helpers/etsSource.mjs';

const PAGES_ROOT = join(ETS_ROOT, 'main', 'ets', 'pages');
const CLOUD_PANE = readFileSync(join(PAGES_ROOT, 'panes', 'CloudChatPane.ets'), 'utf8');
const DOTS_PANE = readFileSync(join(PAGES_ROOT, 'panes', 'DotsPane.ets'), 'utf8');
const CHATS = readFileSync(join(PAGES_ROOT, 'Chats.ets'), 'utf8');
const DETAIL = readFileSync(join(PAGES_ROOT, 'ChatDetail.ets'), 'utf8');

/** 逐字取 `const NAME: string = '…';`（含跨行的 `=\n  '…'` 写法）。 */
function stringConst(source, name) {
  const matched = new RegExp(`const\\s+${name}\\s*:\\s*string\\s*=\\s*'([^'\\n]*)'\\s*;`).exec(source);
  assert.ok(matched, `找不到字符串常量 ${name} 的逐字定义`);
  return matched[1];
}

// b40（mod-chat-declaration）：平板的创建改走声明（`chat-declarations/<tab-id>.json`，`kind` 随声明
// 写进仓库，电脑端按 `kind` 选预设），所以 **dots 也能在本页新建**——旧句「dots 会话要在电脑上以
// Dots 模式新建」把一条已存在的路径说成不存在（与 b35 改云端句同一条理由）。
// 新句仍只讲事实：本页新建（逐字点名弹层里的选项）+ 电脑端 Dots 预设的会话同样会同步过来。
const CLOUD_DETAIL = '先在设置里配置仓库；云端会话可以在本页新建，由电脑在同步后执行创建；电脑上以 Chat 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。';
// b40（DotsPane，old→new）：平板也能声明 dots（新建弹层里选「dots 对话」），所以旧句「dots 会话要在
// 电脑上以 Dots 模式新建，之后随同步出现在这里」不再成立。新句同时说出两条来源：本机声明（逐字点名弹层
// 选项）+ 电脑端 Dots 预设的会话也会同步过来。本面板**没有**新建按钮，所以不写「本页新建」。
const DOTS_PANE_DETAIL = '先在设置里配置仓库；dots 会话可以在新建弹层里选「dots 对话」声明，电脑上以 Dots 模式新建的会话也会同步过来；本页显示上次读取到的同步结果。';
const DOTS_CHATS_DETAIL = 'dots 会话也可以在本页新建（在新建弹层里选「dots 对话」），电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。';
const DETAIL_SENTENCE = '在电脑上继续：打开远程控制页，用你自己的 DSH 继续这条会话；本页只读，写入仍是电脑端的事。';

const OLD_PROMISES = [
  '回到本页即可看到',
  '可查看实例并对会话发指令',
  '所有操作需你确认',
  '当前为只读预览',
  '之后云端会话会在后台自动同步过来',
  '之后 dots 会话会在后台自动同步过来',
  '从首页「与 dots 对话」'
];

describe('跨页云端 / dots 文案 parity（b24 cloud-copy）', () => {
  test('PC-01 云端空态两页逐字节相同且等于批准句', () => {
    const pane = stringConst(CLOUD_PANE, 'EMPTY_CLOUD_DETAIL');
    const chats = stringConst(CHATS, 'EMPTY_CLOUD_DETAIL');
    assert.equal(pane, CLOUD_DETAIL, 'CloudChatPane 的云端空态事实句必须逐字等于批准句');
    assert.equal(chats, CLOUD_DETAIL, 'Chats.ets 的云端空态事实句必须逐字等于批准句');
    assert.equal(pane, chats, '两处云端空态事实句必须逐字节相同（中国大陆标点 / 空格 / 句号都不许漂移）');
  });

  test('PC-02 pages/** 全树不含旧时效承诺与旧发指令能力承诺', () => {
    const files = listFiles(PAGES_ROOT, ['.ets']);
    assert.ok(files.length > 10, `扫描集合必须非空（实测 ${files.length} 个 .ets），不能 vacuous pass`);
    const forbidden = ['回到本页即可看到', '可查看实例并对会话发指令'];
    const violations = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const shape of forbidden) {
        if (source.includes(shape)) {
          violations.push(`${relToEts(file)} [${shape}]`);
        }
      }
    }
    assert.deepEqual(violations, [], `pages/** 不得残留旧承诺（含注释）：\n${violations.join('\n')}`);
  });

  test('PC-03 四句空态均含电脑端创建路径并以诚实的现状句结尾', () => {
    const cases = [
      ['CloudChatPane.EMPTY_CLOUD_DETAIL', stringConst(CLOUD_PANE, 'EMPTY_CLOUD_DETAIL'), '以 Chat 模式新建', '本页显示上次读取到的同步结果。'],
      ['Chats.EMPTY_CLOUD_DETAIL', stringConst(CHATS, 'EMPTY_CLOUD_DETAIL'), '以 Chat 模式新建', '本页显示上次读取到的同步结果。'],
      ['DotsPane.EMPTY_DOTS_DETAIL', stringConst(DOTS_PANE, 'EMPTY_DOTS_DETAIL'), '以 Dots 模式新建', '本页显示上次读取到的同步结果。'],
      ['Chats.EMPTY_DOTS_DETAIL', stringConst(CHATS, 'EMPTY_DOTS_DETAIL'), '以 Dots 模式新建', '本页只读查看，暂不能发指令。']
    ];
    const expected = [CLOUD_DETAIL, CLOUD_DETAIL, DOTS_PANE_DETAIL, DOTS_CHATS_DETAIL];
    for (let i = 0; i < cases.length; i += 1) {
      const [label, detail, creation, tail] = cases[i];
      assert.equal(detail, expected[i], `${label} 必须逐字等于批准句`);
      assert.ok(detail.includes(creation), `${label} 必须包含创建路径「${creation}」，实测「${detail}」`);
      assert.ok(detail.endsWith(tail), `${label} 必须以诚实现状句「${tail}」结尾，实测「${detail}」`);
      for (const shape of OLD_PROMISES) {
        assert.equal(detail.includes(shape), false, `${label} 不得残留旧承诺「${shape}」，实测「${detail}」`);
      }
    }
  });

  test('PC-04 ChatDetail 出口说明只跳远程页，不声称接管本条会话', () => {
    const matched = /Text\('([^'\n]*写入仍是电脑端的事[^'\n]*)'\)/.exec(DETAIL);
    assert.ok(matched, 'ChatDetail 必须有一条含「写入仍是电脑端的事」的 Text 说明');
    assert.equal(matched[1], DETAIL_SENTENCE, '出口说明必须逐字等于批准句');
    assert.equal(matched[1].includes('接管这条会话'), false, '出口说明不得声称接管本条会话（只带 url 跳远程页）');
    assert.match(DETAIL, /label: '在电脑上继续'/, '按钮标签保持「在电脑上继续」');
    assert.match(DETAIL, /router\.pushUrl\(\{ url: routeToRemote\(\), params: \{ url: this\.remoteUrl \} \}\)/,
      '路由不得改动：只 push 远程页并带归一后的 url');
  });

  test('PC-05 dots 只读副标题与禁用发指令控件未被本批顺手改掉', () => {
    assert.equal(stringConst(DOTS_PANE, 'DOTS_SUBTITLE'), 'dots 只读查看会话，暂不能发指令。',
      'DotsPane 的副标题必须保持只读口径');
    assert.match(DOTS_PANE, /Text\(`发指令（\$\{this\.refusalReason\}）`\)[\s\S]{0,400}\.enabled\(false\)/,
      '发指令必须保持禁用并把 typed 原因渲染在 Text 上（今天不能发指令）');
  });
});
