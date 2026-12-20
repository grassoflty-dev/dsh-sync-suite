window.__ModuleLoader__.load({
  id: 'dsh-schedule',
  factory(require)
  {
    const React = require('react')
    const h = React.createElement

    // 所有请求发往当前 DSH 宿主，表单内容不进入聊天工具。
    async function request(action, fields = {})
    {
      const response = await fetch('/api/dsh-schedule/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...fields })
      })
      const result = await response.json().catch(() => ({}))

      if (!response.ok || result.error)
      {
        throw new Error(result.error || `无法加载日程设置（HTTP ${response.status}）。`)
      }

      return result
    }

    // 在 DSH 设置面板内编辑地址和凭据。
    function ScheduleSettings()
    {
      const [url, setUrl] = React.useState('')
      const [savedUrl, setSavedUrl] = React.useState('')
      const [token, setToken] = React.useState('')
      const [username, setUsername] = React.useState('')
      const [busy, setBusy] = React.useState(true)
      const [enabled, setEnabled] = React.useState(false)
      const [status, setStatus] = React.useState('正在读取日程设置…')
      const unavailable = '日程设置暂不可用，请确认已在本机登录 DSH。'

      React.useEffect(() =>
      {
        let mounted = true

        request('read').then(result =>
        {
          if (!mounted)
          {

            return
          }
          setUrl(result.url)
          setSavedUrl(result.url)
          setEnabled(!result.overridden)
          setStatus(result.overridden ? '请清除 SCHEDULE_GIT_URL 覆盖后重新打开设置。'
            : result.url ? '' : '填写仓库地址和令牌后保存。')
          setBusy(false)
        }).catch(error =>
        {
          if (mounted)
          {
            setStatus(error.message || unavailable)
            setBusy(false)
          }
        })

        return () =>
        {
          mounted = false
        }
      }, [])

      async function save(event)
      {
        let result

        event.preventDefault()
        setBusy(true)
        setStatus('正在保存…')
        try
        {
          result = await request('save', { url, token, username })
          setUrl(result.url)
          setSavedUrl(result.url)
          setToken('')
          setStatus('设置已保存。点击测试连接检查读取权限。')
        }
        catch (error)
        {
          setStatus(error instanceof SyntaxError ? unavailable : error.message)
        }
        finally
        {
          setBusy(false)
        }
      }

      async function test()
      {
        setBusy(true)
        setStatus('正在检查 main 分支…')
        try
        {
          await request('test', { url })
          setStatus('连接成功，可以读取日程。')
        }
        catch (error)
        {
          setStatus(error instanceof SyntaxError ? unavailable : error.message)
        }
        finally
        {
          setBusy(false)
        }
      }

      return h('form', { onSubmit: save, autoComplete: 'off', style: { maxWidth: '35rem' } },
        h('h2', null, '配置 Git 日程'),
        h('fieldset', { disabled: busy || !enabled, style: { display: 'grid', gap: '1rem', border: 0, padding: 0 } },
          h('label', null, 'Gitee 仓库地址', h('input', {
            type: 'url', value: url, required: true, maxLength: 512,
            placeholder: 'https://gitee.com/owner/calendar.git', onChange: event => setUrl(event.target.value),
            style: { display: 'block', width: '100%' }
          })),
          h('label', null, 'Gitee 访问令牌', h('input', {
            type: 'password', value: token, maxLength: 512, autoComplete: 'new-password',
            placeholder: '留空则保留已保存的凭据', onChange: event => setToken(event.target.value),
            style: { display: 'block', width: '100%' }
          })),
          h('label', null, '用户名（选填）', h('input', {
            type: 'text', value: username, maxLength: 128, onChange: event => setUsername(event.target.value),
            style: { display: 'block', width: '100%' }
          })),
          h('div', { style: { display: 'flex', gap: '0.75rem' } },
            h('button', { type: 'submit' }, '保存设置'),
            h('button', { type: 'button', disabled: !savedUrl || url !== savedUrl || Boolean(token), onClick: test },
              '测试连接'))),
        h('p', { role: 'status' }, status))
    }

    return {
      inject: ['slots'],
      apply(ctx)
      {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'dsh-schedule', label: () => '日程', order: 71
        }, ScheduleSettings))
      }
    }
  }
})
