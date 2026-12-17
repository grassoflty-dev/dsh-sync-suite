// 跨页云端 / dots 文案 parity 守卫（b24 cloud-copy；b46 retarget 三句空态）。只用 node: 内建模块，无新依赖。
// 为什么单列一份：旧守卫只钉「两面板只差名词」和「页面保留自己的时效承诺」，于是三处用户可见文案
// 会各自漂移——配置仓库被说成会自动产生会话、dots 被说成能发指令、详情页被说成接管本条会话。
// 这份守卫把 Designer 批准的四句逐字钉住，并把旧承诺在整片 pages/** 与四句里都列为绝迹形状。
// b46 为什么重钉：平板自 b40 起走声明文件，电脑端只是消费声明，但上一版云句写成「由电脑在同步后执行
// 创建」、dots 句写成「选「dots 对话」声明」，读起来像本页只负责发起、还要等电脑同意或等电脑下次同步。
// 新四句只讲用户看得到的事实：本页就能新建（逐字点名弹层里的选项）、内容随后台同步到达、电脑端的会话
// 是**额外来源**而不是放行闸门；「声明」是内部实现词，不进用户可见文案。末尾仍是诚实的现状句
// （上次读取到的同步结果 / 只读暂不能发指令）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, relToEts } from './helpers/etsSource.mjs';

const PAGES_ROOT = join(ETS_ROOT, 'main', 'ets', 'pages');
const LOCAL_DSH_PANE = readFileSync(join(PAGES_ROOT, 'panes', 'LocalDshPane.ets'), 'utf8');
const CHATS = readFileSync(join(PAGES_ROOT, 'Chats.ets'), 'utf8');
const DETAIL = readFileSync(join(PAGES_ROOT, 'ChatDetail.ets'), 'utf8');

/** 逐字取 `const NAME: string = '…';`（含跨行的 `=\n  '…'` 写法）。 */
function stringConst(source, name) {
  const matched = new RegExp(`const\\s+${name}\\s*:\\s*string\\s*=\\s*'([^'\\n]*)'\\s*;`).exec(source);
  assert.ok(matched, `找不到字符串常量 ${name} 的逐字定义`);
  return matched[1];
}

// b46（云端空态，retarget）：上一版（b40）写成「云端会话可以在本页新建，由电脑在同步后执行创建」，
// 把电脑端说成真正执行创建的人——用户读到的是「我点了，但要等电脑同意 / 电脑下次同步」。平板现在只在
// 本页新建并把声明写进仓库，电脑端消费声明（按 kind 选预设），它不是放行闸门。新句因此改成「内容会随后台
// 同步到达」，并保留「电脑上以 Chat 模式新建的会话也会同步过来」——电脑是**额外来源**，不参与本页这次创建。
// 这里也刻意不写「声明」：那是内部实现词（chat-declarations/<tab-id>.json），用户动作只有「新建」。
const CLOUD_DETAIL = '先在设置里配置仓库；本页「在电脑上新建会话」可选「官方对话」，内容会随后台同步到达；电脑上以「官方对话」新建的会话也会同步过来；本页显示上次读取到的同步结果。';
// b69（LocalDshPane，retarget）：DotsPane 与 CloudChatPane 合并为一张同步会话列表（chat + dots 两种预设），
// 新建入口统一为「在电脑上新建会话」（模式在弹层里选：官方对话 / Dots 模式）。空态只讲事实：配置仓库 +
// 本页「在电脑上新建会话」（选择模式）+ 内容随后台同步到达 + 电脑是额外来源；同样保留「不把电脑写成执行创建者 /
// 内部词不进文案」的纪律。b73 把「本页新建」措辞换成按钮名「在电脑上新建会话」。
const LOCAL_DSH_DETAIL = '先在设置里配置仓库；本页「在电脑上新建会话」可选「官方对话」或「Dots 模式」，内容会随后台同步到达；电脑上以「官方对话」或「Dots 模式」新建的会话也会同步过来；本页显示上次读取到的同步结果。';
// b46（Chats 页 dots 空态，retarget）：与 DotsPane 同一条理由（内容随后台同步到达、电脑只是额外来源）。
// 差别在本页有新建入口，所以保留「在本页『在电脑上新建会话』（在新建弹层里选「Dots 模式」）」；尾巴按本页真实能力写
// 「本页只读查看，暂不能发指令。」，不套用面板那句「上次读取到的同步结果」。
const DOTS_CHATS_DETAIL = 'Dots 模式会话也可以在本页「在电脑上新建会话」（在新建弹层里选「Dots 模式」），内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。';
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
  test('PC-01 Chats 云端空态保持批准句；合并面板空态逐字钉住新批准句', () => {
    const pane = stringConst(LOCAL_DSH_PANE, 'EMPTY_LOCAL_DSH_DETAIL');
    const chats = stringConst(CHATS, 'EMPTY_CLOUD_DETAIL');
    assert.equal(pane, LOCAL_DSH_DETAIL, 'LocalDshPane 的合并空态事实句必须逐字等于批准句');
    assert.equal(chats, CLOUD_DETAIL, 'Chats.ets 的云端空态事实句必须逐字等于批准句');
    // 合并面板覆盖两种预设：文案必须点名两个模式，且不把电脑写成审批 / 执行创建者。
    assert.ok(pane.includes('「官方对话」') && pane.includes('「Dots 模式」'),
      '合并空态必须同时点名「官方对话」与「Dots 模式」两种预设显示名');
    assert.equal(/切换|改为/.test(pane), false, '合并空态不得出现创建后切换 / 改动模式的说法');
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

  test('PC-03 三句空态均含电脑端创建路径并以诚实的现状句结尾', () => {
    const cases = [
      ['LocalDshPane.EMPTY_LOCAL_DSH_DETAIL', stringConst(LOCAL_DSH_PANE, 'EMPTY_LOCAL_DSH_DETAIL'), '以「官方对话」或「Dots 模式」新建', '本页显示上次读取到的同步结果。'],
      ['Chats.EMPTY_CLOUD_DETAIL', stringConst(CHATS, 'EMPTY_CLOUD_DETAIL'), '以「官方对话」新建', '本页显示上次读取到的同步结果。'],
      ['Chats.EMPTY_DOTS_DETAIL', stringConst(CHATS, 'EMPTY_DOTS_DETAIL'), '以 Dots 模式新建', '本页只读查看，暂不能发指令。']
    ];
    const expected = [LOCAL_DSH_DETAIL, CLOUD_DETAIL, DOTS_CHATS_DETAIL];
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

  test('PC-05 合并面板只读副标题与禁用发指令控件保留（未被本批顺手改掉）', () => {
    assert.equal(stringConst(LOCAL_DSH_PANE, 'PANE_SUBTITLE'), '同步会话只读查看，暂不能发指令。',
      'LocalDshPane 的副标题必须保持只读口径');
    assert.match(LOCAL_DSH_PANE, /Text\(`发指令（\$\{this\.refusalReason\}）`\)[\s\S]{0,400}\.enabled\(false\)/,
      '发指令必须保持禁用并把 typed 原因渲染在 Text 上（今天不能发指令）');
  });

  // b46 加强项（纯新增）：逐字钉住还不够——只要有一句把电脑写成「等你同意 / 排队 / 待处理」的闸门，
  // parity 依旧会绿。这里把批准句一起过一遍审批 / 排队词汇，并把 b40 的旧形状（「由电脑在同步后
  // 执行创建」、内部词「声明」）也列进同一张违规表，避免它们从别的措辞绕回来。
  test('PC-06 批准句不含审批 / 排队词汇，也不含「等电脑执行」与内部词「声明」', () => {
    const sentences = [
      ['LocalDshPane.EMPTY_LOCAL_DSH_DETAIL', LOCAL_DSH_DETAIL],
      ['Chats.EMPTY_CLOUD_DETAIL', CLOUD_DETAIL],
      ['Chats.EMPTY_DOTS_DETAIL', DOTS_CHATS_DETAIL],
      ['ChatDetail.DETAIL_SENTENCE', DETAIL_SENTENCE]
    ];
    const shapes = [
      '等电脑', '等待电脑', '电脑同意', '审批', '同意', '已请求', '待建', '排队', '队列', '待处理',
      '电脑下次同步', '由电脑在同步后执行创建', '「dots 对话」声明'
    ];
    const violations = [];
    for (const [label, detail] of sentences) {
      for (const shape of shapes) {
        if (detail.includes(shape)) {
          violations.push(`${label} [${shape}]`);
        }
      }
    }
    // 非 vacuous：批准句必须真是四句（表被清空或漏句不许静默通过）。
    assert.equal(sentences.length, 4, `批准句必须是四句，实测 ${sentences.length} 句`);
    assert.deepEqual(violations, [], `四句批准句不得出现审批 / 排队词汇或「等电脑执行」形状：\n${violations.join('\n')}`);
  });
});
