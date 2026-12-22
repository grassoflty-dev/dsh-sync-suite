import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

export function source(path)
{
  const url = new URL('../../entry/src/main/ets/' + path + '.ets', import.meta.url);

  return readFileSync(url, 'utf8').replace(/\r\n/g, '\n');
}

/** 只运行页面的状态与事件处理方法。数据、日期和网络均使用测试替身。 */
export function fixture(code, names, context)
{
  const methods = names.map(name =>
  {
    const start = code.search(new RegExp('^  (?:private )?(?:async )?' + name + '\\(', 'm'));
    const end = code.indexOf('\n  }', start);

    assert.ok(start >= 0 && end > start, '缺少方法 ' + name);

    return code.slice(start, end + 4);
  });
  const js = ts.transpile('class Form {\n' + methods.join('\n') + '\n}', { target: ts.ScriptTarget.ES2021 });

  return runInNewContext(js + '\nnew Form()', context);
}
