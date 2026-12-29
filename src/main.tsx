import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Layers,
  Plus,
  LayoutGrid,
  LoaderCircle,
  CircleCheck,
  CircleX,
  Building2,
  UserRound,
  CalendarDays,
  Trash2,
  FileText,
  FolderOpen,
  SlidersHorizontal,
  ChevronRight,
  Eye,
  House,
  HardHat,
  Monitor,
  Leaf,
  BookOpen,
  Hospital,
  LogOut,
  LogIn,
  ExternalLink,
} from 'lucide-react'
import './style.css'

import CreateProject from './CreateProject'
import { labels, type Project, type Submission } from './projects'
import ProjectDetails from './ProjectDetails'
import { removeProject, submitProject, listProjects, getProject } from './adp'

import AuthDialog, { type AuthIntent } from './AuthDialog'
import { authenticate, useSession, type User } from './account'
import './account.css'
import { preview, walkthrough } from './preview'

const filters = [
  { id: 'all', name: '全部', icon: LayoutGrid },
  { id: 'running', name: '进行中', icon: LoaderCircle },
  { id: 'success', name: '已完成', icon: CircleCheck },
  { id: 'failed', name: '失败', icon: CircleX },
] as const
const icons = [House, Monitor, Leaf, BookOpen, Hospital, HardHat]

const go = (path: string) => {
  location.hash = path
}

function App() {
  const { user, error, check, change } = useSession()
  if (user === undefined)
    return (
      <main className="session-load">
        {error ? (
          <>
            <p role="alert">无法连接工作台，请检查服务是否已启动。</p>
            <button className="primary" onClick={check}>
              重新连接
            </button>
          </>
        ) : (
          '正在连接工作台…'
        )}
      </main>
    )
  return <Workbench key={user?.id ?? 'guest'} user={user} changeAccount={change} />
}

function Workbench({
  user,
  changeAccount,
}: {
  user: User | null
  changeAccount: (user: User | null, path?: string) => void
}) {
  const guest = !user
  function resolveRoute() {
    const path = location.hash.slice(1)
    let intent: AuthIntent | undefined
    if (guest && !preview) {
      if (path === '/login') intent = 'login'
      else if (path === '/register') intent = 'register'
      else if (/^\/new(?:\/|$)/.test(path)) intent = 'create'
      else if (path.startsWith('/project/') && !path.startsWith('/project/XM-')) intent = 'required'
    }
    const home =
      intent ||
      path === '/login' ||
      path === '/register' ||
      (preview && path.startsWith('/new/')) ||
      (!guest && path.startsWith('/project/XM-'))
    return { path: home ? '/' : path, intent }
  }
  const [intent, setIntent] = useState<AuthIntent | undefined>(() => resolveRoute().intent)
  const [loggingOut, setLoggingOut] = useState(false)
  const [authError, setAuthError] = useState('')
  function newProject() {
    if (guest && !preview) setIntent('create')
    else go('/new')
  }
  async function signOut() {
    setLoggingOut(true)
    try {
      await authenticate('logout')
      changeAccount(null)
    } catch {
      setAuthError('退出登录失败，请检查网络后重试。')
    } finally {
      setLoggingOut(false)
    }
  }
  const [projects, setProjects] = useState<Project[]>([])
  const [loaded, setLoaded] = useState<string | null>(null)
  const [record, setRecord] = useState<Project>()
  const [refresh, setRefresh] = useState(0)
  const [connection, setConnection] = useState('')
  const [filter, setFilter] = useState('all')
  const [route, setRoute] = useState(() => resolveRoute().path)
  const [error, setError] = useState('')

  const home = !route || route === '/'
  const id = route.match(/^\/(?:project|new\/from)\/([a-f0-9-]{36}|XM-2026-00[1-6])$/)?.[1]
  const ready = loaded === route
  const current = ready && route.startsWith('/project/') ? record : undefined
  const previous = ready && route.startsWith('/new/from/') ? record : undefined
  const creating = route === '/new' || !!previous

  useEffect(() => {
    const change = () => {
      const next = resolveRoute()
      if (next.path !== route) {
        setLoaded(null)
        setRecord(undefined)
      }
      setError('')
      setConnection('')
      setRoute(next.path)
      setIntent(next.intent)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [route])

  useEffect(() => {
    let controller: AbortController | undefined
    let timer: number | undefined
    let polling = false
    function pause() {
      controller?.abort()
      controller = undefined
      window.clearTimeout(timer)
    }
    async function load(signal: AbortSignal) {
      try {
        if (home) {
          const rows = await listProjects(signal)
          if (signal.aborted) return
          setProjects(rows)
          polling = false
        } else if (id) {
          const data = await getProject(id, signal)
          if (signal.aborted) return
          setRecord(data ?? undefined)
          polling = !guest && data?.status === 'running' && route.startsWith('/project/')
        } else {
          setRecord(undefined)
          polling = false
        }
        setError('')
        setConnection('')
        setLoaded(route)
      } catch {
        if (signal.aborted) return
        if (polling) setConnection('暂时无法获取进度，正在重新连接…')
        else {
          setLoaded(null)
          setError('暂时无法读取项目，正在重新连接…')
        }
        polling = true
      }
      if (polling && !signal.aborted) timer = window.setTimeout(() => void load(signal), 2000)
    }
    function sync() {
      if (document.hidden) pause()
      else if (!controller) {
        controller = new AbortController()
        void load(controller.signal)
      }
    }
    sync()
    window.addEventListener('pagehide', pause)
    window.addEventListener('pageshow', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      pause()
      window.removeEventListener('pagehide', pause)
      window.removeEventListener('pageshow', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [home, id, route, refresh, guest])

  async function create(data: Submission) {
    const id = crypto.randomUUID()
    await submitProject(id, data)
    setFilter('all')
    go('/project/' + id)
  }

  async function remove(id: string) {
    try {
      await removeProject(id)
      setProjects((rows) => rows.filter((p) => p.id !== id))
      setError('')
    } catch {
      setError('删除失败，请稍后重试。')
    }
  }
  const list = projects.filter((p) => filter === 'all' || p.status === filter)

  return (
    <>
      <header>
        <span className="brand">
          <Layers size={25} />
        </span>
        <strong>AI投标方案生成工作台</strong>
        <div className="account-tools">
          {preview ? (
            <a
              className="source-link"
              href="https://github.com/yanting-ZH/bid-desk"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub 源码 <ExternalLink size={14} />
            </a>
          ) : user ? (
            <div className="account-user">
              <span className="account-avatar">{Array.from(user.username)[0].toUpperCase()}</span>
              <span className="account-name" title={user.username}>
                {user.username}
              </span>
              <button type="button" onClick={signOut} disabled={loggingOut} aria-label="退出登录">
                <LogOut size={16} />
                <span>退出登录</span>
              </button>
            </div>
          ) : (
            <div className="guest-actions">
              <button onClick={() => setIntent('login')}>
                <LogIn size={17} />
                登录
              </button>
              <button onClick={() => setIntent('register')}>注册</button>
            </div>
          )}
          {creating ? (
            <a className="back" href="#/">
              返回项目列表
            </a>
          ) : (
            <button className="primary" onClick={newProject}>
              <Plus size={17} />
              {preview ? '体验新建项目' : '新建项目'}
            </button>
          )}
        </div>
      </header>
      {authError && (
        <p className="auth-error" role="alert">
          {authError}
        </p>
      )}
      {guest && intent && (
        <AuthDialog
          key={intent}
          intent={intent}
          onClose={() => {
            if (resolveRoute().intent) history.replaceState(null, '', '#/')
            setIntent(undefined)
          }}
          onSuccess={(account) => changeAccount(account, intent === 'create' ? '/new' : '/')}
        />
      )}
      {!ready ? (
        <main>{error ? <p role="alert">{error}</p> : '正在加载项目…'}</main>
      ) : creating ? (
        <CreateProject key={route} previous={walkthrough ?? previous} onCreate={create} />
      ) : current ? (
        <ProjectDetails
          key={current.id}
          project={current}
          requireLogin={guest ? newProject : undefined}
          onResult={() => setRefresh((n) => n + 1)}
          connection={connection}
        />
      ) : (
        <div className="shell">
          <aside>
            <h3>
              <SlidersHorizontal size={16} />
              项目筛选
            </h3>
            {filters.map((f) => (
              <button
                key={f.id}
                className={filter === f.id ? 'selected' : ''}
                onClick={() => {
                  setFilter(f.id)
                  go('/')
                }}
              >
                <f.icon size={17} />
                {f.name}
                <small>{projects.filter((p) => f.id === 'all' || p.status === f.id).length}</small>
              </button>
            ))}
          </aside>

          <main>
            <nav>
              <Layers size={14} /> 工作台 <ChevronRight size={13} /> <a href="#/">项目管理</a>
              {!home && (
                <>
                  {' '}
                  <ChevronRight size={13} /> 项目详情
                </>
              )}
            </nav>
            {error && <p role="alert">{error}</p>}
            {home ? (
              <>
                <section className="title">
                  <h1>项目管理</h1>
                  <span>共 {projects.length} 个项目</span>
                  {guest && (
                    <span className="demo-label">
                      <Eye size={15} />
                      {preview ? '示例数据' : '游客演示'}
                    </span>
                  )}
                </section>
                <div className="listTitle">
                  <FolderOpen size={18} />
                  <b>
                    {filter === 'all'
                      ? '全部项目'
                      : filters.find((f) => f.id === filter)?.name + '项目'}
                  </b>
                  <em>{list.length}</em>
                  {preview && (
                    <a className="example-link" href="#/project/XM-2026-004">
                      <FileText size={15} /> 查看示例方案 <ChevronRight size={14} />
                    </a>
                  )}
                </div>
                <div className="grid">
                  {list.map((p) => {
                    const idx = guest
                        ? Number(p.id.slice(-1)) - 1
                        : parseInt(p.id.slice(0, 2), 16) % icons.length,
                      Icon = icons[idx] || FileText
                    return (
                      <article key={p.id} onClick={() => go('/project/' + p.id)}>
                        <div className="cardTop">
                          <i className={'tile tone' + idx}>
                            <Icon size={23} />
                          </i>
                          <span className={'badge ' + p.status}>{labels[p.status]}</span>
                        </div>
                        <h2>
                          <a href={'#/project/' + p.id}>{p.name}</a>
                        </h2>
                        <div className="meta">
                          <div>
                            <Building2 />
                            招标单位 <span>{p.bidder}</span>
                          </div>
                          <div>
                            <UserRound />
                            负责人 <span>{p.owner || '未指定'}</span>
                          </div>
                          <div>
                            <CalendarDays />
                            截标日期 <span>{p.deadline.replace('T', ' ') || '未设置'}</span>
                          </div>
                        </div>
                        <footer>
                          <a href={'#/project/' + p.id}>
                            <Eye size={15} />
                            查看详情
                          </a>
                          {!guest && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                if (confirm('确定删除“' + p.name + '”？')) remove(p.id)
                              }}
                            >
                              <Trash2 size={14} />
                              删除
                            </button>
                          )}
                        </footer>
                      </article>
                    )
                  })}
                </div>
                {!list.length && (
                  <section className="empty">
                    <div className="empty-art">
                      <FolderOpen size={38} strokeWidth={1.55} />
                    </div>
                    {!projects.length ? (
                      <>
                        <p>这里空空如也，让我们创建一份新的标书文件吧</p>
                        <button className="primary" onClick={newProject}>
                          <Plus size={17} />
                          新建项目
                        </button>
                      </>
                    ) : (
                      <>
                        <p>暂无符合当前筛选条件的项目</p>
                        <button className="subtle" onClick={() => setFilter('all')}>
                          查看全部项目
                        </button>
                      </>
                    )}
                  </section>
                )}
              </>
            ) : (
              <p>
                项目不存在。<a href="#/">返回项目列表</a>
              </p>
            )}
          </main>
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
