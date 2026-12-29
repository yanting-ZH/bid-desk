import { useEffect, useState, useMemo, memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfm } from 'micromark-extension-gfm'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import type { Nodes } from 'mdast'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  ListTree,
  LoaderCircle,
  Paperclip,
  RefreshCw,
  ScrollText,
  UserRound,
} from 'lucide-react'
import { formatSize, labels, type Project } from './projects'
import { submitProject } from './adp'
import { projectFetch } from './account'
import { preview } from './preview'
import { readText } from './generate'
import './details.css'

interface DetailProps {
  project: Project
  onResult: () => void
  connection: string
  requireLogin?: () => void
}

function time(value: string | number) {
  return new Date(value).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function Info({ project: p }: { project: Project }) {
  const fields = [
    { label: '招标单位', text: p.bidder, icon: Building2 },
    { label: '负责人', text: p.owner || '未指定', icon: UserRound },
    { label: '截标日期', text: p.deadline.replace('T', ' ') || '未设置', icon: CalendarDays },
    { label: '上传文件名', text: p.fileName || '未上传', icon: Paperclip },
  ]
  return (
    <section className="project-info panel">
      <div className="project-heading">
        <span className="info-symbol">
          <FolderOpen size={25} />
        </span>
        <h1>{p.name}</h1>
        <span className={'badge ' + p.status}>{labels[p.status]}</span>
      </div>
      <dl className="project-fields">
        {fields.map((field) => (
          <div key={field.label}>
            <dt>
              <field.icon size={16} />
              {field.label}
            </dt>
            <dd>{field.text}</dd>
          </div>
        ))}
      </dl>
      <details className="project-more">
        <summary>
          <ChevronDown size={16} />
          更多项目信息
        </summary>
        <p>项目编号　{p.id}</p>
        <p>创建时间　{time(p.createdAt)}</p>
        {p.notes && <p>备注　{p.notes}</p>}
        {p.requirements && (
          <>
            <strong>生成要求</strong>
            <p>{p.requirements}</p>
          </>
        )}
      </details>
    </section>
  )
}

function Progress({ project, connection, requireLogin }: DetailProps) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (requireLogin) return
    const timer = setInterval(() => setNow(Date.now()), 2000)
    return () => clearInterval(timer)
  }, [requireLogin])
  const seconds = requireLogin
    ? 96
    : Math.max(0, Math.floor((now - (project.startedAt ?? Date.parse(project.createdAt))) / 1000))
  return (
    <section className="progress-panel panel">
      <div className="progress-intro">
        <LoaderCircle size={22} className="spin" />
        <h2>正在解析招标文件并生成方案，预计需要3-5分钟...</h2>
        <span>
          已耗时 {Math.floor(seconds / 60)}分{seconds % 60}秒
        </span>
      </div>
      <div className="progress-track" role="progressbar" aria-label="生成方案中">
        <div />
      </div>
      <p role="status">
        {requireLogin
          ? '这是演示进度，未发起真实生成任务。'
          : connection || '后台生成中，可以先去做别的，回来再看'}
      </p>
    </section>
  )
}

function failureInfo(failure = '') {
  if (/等待文件上传|仍要求上传|没收到文件|未收到文件|请上传/.test(failure))
    return ['等待文件上传', 'AI没收到文件，检查上传是否成功']
  if (/超时|timeout/i.test(failure)) return ['AI生成超时', '可能文件太大或AI繁忙，请重试']
  if (/链接|下载失败|无法访问|PUBLIC_BASE_URL|Failed to fetch/i.test(failure))
    return ['文件链接无法访问', '请检查网络连接或重新上传招标文件。']
  return ['方案生成失败', failure || '请检查招标文件或稍后重试。']
}

function Failure({ project, onResult, requireLogin }: DetailProps) {
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const [title, tip] = failureInfo(error || project.failure)
  const reupload = '#/new/from/' + project.id
  async function retry() {
    if (requireLogin) return requireLogin()
    setRetrying(true)
    setError('')
    try {
      await submitProject(project.id)
      onResult()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请稍后重试。')
    } finally {
      setRetrying(false)
    }
  }
  return (
    <section className="failure-panel panel">
      {project.status === 'failed' && (
        <div className="warning" role="alert">
          <AlertTriangle size={22} />
          <div>
            <h2>{title}</h2>
            <p>{tip}</p>
          </div>
        </div>
      )}
      {project.status === 'ready' && (
        <p role="status">{error || '招标文件已就绪，可以开始生成。'}</p>
      )}
      <div className="retry-actions">
        {preview ? (
          <a href="#/new">体验新建项目</a>
        ) : (
          <>
            <button className="primary" onClick={retry} disabled={retrying}>
              <RefreshCw size={16} className={retrying ? 'spin' : ''} />
              {retrying ? '正在提交…' : project.status === 'ready' ? '开始生成' : '重新生成'}
            </button>
            <a
              href={reupload}
              onClick={
                requireLogin
                  ? (event) => {
                      event.preventDefault()
                      requireLogin()
                    }
                  : undefined
              }
            >
              重新上传文件
            </a>
          </>
        )}
      </div>
    </section>
  )
}

function Original({ project }: { project: Project }) {
  const [text, setText] = useState<string>()
  const path = '/api/projects/' + project.id + '/original'
  useEffect(() => {
    if (project.fileType !== 'txt') return
    const controller = new AbortController()
    async function load() {
      try {
        const response = await projectFetch(path, { signal: controller.signal })
        if (!response.ok) throw Error()
        const content = await readText(await response.blob())
        if (!controller.signal.aborted) setText(content)
      } catch {
        if (!controller.signal.aborted) setText('原文件暂时无法读取，请稍后重试。')
      }
    }
    void load()
    return () => controller.abort()
  }, [path, project.fileType, project.fileName])
  if (project.originalExcerpt)
    return (
      <div className="original-text">
        <strong>招标文件节选（演示）</strong>
        <p>{project.originalExcerpt}</p>
      </div>
    )
  if (!project.fileName) return <p className="original-file">此项目未上传原文件。</p>
  if (project.fileType === 'txt')
    return <div className="original-text">{text ?? '正在读取文件…'}</div>
  return (
    <div className="original-file">
      <FileText size={40} />
      <strong>{project.fileName}</strong>
      <span>{formatSize(project.fileSize ?? 0)}</span>
      <a className="primary" href={path} download>
        <Download size={16} />
        下载查看原文件
      </a>
    </div>
  )
}

function plain(node: Nodes): string {
  if ('value' in node) return node.value
  if ('children' in node) return node.children.map(plain).join('')
  return ''
}

function summarize(markdown: string) {
  const root = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
  const headings = root.children.filter((node) => node.type === 'heading')
  let depth = Math.min(...headings.map((h) => h.depth))
  if (
    depth === 1 &&
    headings.filter((h) => h.depth === 1).length === 1 &&
    headings.some((h) => h.depth === 2)
  )
    depth = 2
  const chapters = headings
    .filter((h) => h.depth === depth)
    .map((h) => ({ name: plain(h), line: h.position?.start.line }))
  const count = Array.from(plain(root).replace(/\s/g, '')).length
  return { count, chapters }
}

const ResultBody = memo(function ResultBody({
  markdown,
  chapters,
}: {
  markdown: string
  chapters: ReturnType<typeof summarize>['chapters']
}) {
  const hasOutline = chapters.length >= 3
  return (
    <div className={hasOutline ? 'reading-layout' : 'reading-layout single'}>
      {hasOutline && (
        <div className="outline">
          <div>
            <ListTree size={17} />
            章节目录
          </div>
          {chapters.map((chapter) => (
            <button
              key={chapter.line}
              onClick={() =>
                document
                  .getElementById('section-' + chapter.line)
                  ?.scrollIntoView({ block: 'start' })
              }
            >
              {chapter.name}
            </button>
          ))}
        </div>
      )}
      <div className="markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            h1: ({ node, children }) => (
              <h2 id={'section-' + node?.position?.start.line}>{children}</h2>
            ),
            h2: ({ node, children }) => (
              <h2 id={'section-' + node?.position?.start.line}>{children}</h2>
            ),
            h3: ({ node, children }) => (
              <h3 id={'section-' + node?.position?.start.line}>{children}</h3>
            ),
            h4: ({ node, children }) => (
              <h4 id={'section-' + node?.position?.start.line}>{children}</h4>
            ),
            h5: ({ node, children }) => (
              <h5 id={'section-' + node?.position?.start.line}>{children}</h5>
            ),
            h6: ({ node, children }) => (
              <h6 id={'section-' + node?.position?.start.line}>{children}</h6>
            ),
            table: ({ children }) => (
              <div className="table-frame">
                <table>{children}</table>
              </div>
            ),
            img: ({ alt }) => <span>{alt}</span>,
          }}
        >
          {markdown}
        </ReactMarkdown>
      </div>
    </div>
  )
})

function Results({ project: p }: { project: Project }) {
  const [original, setOriginal] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const markdown = p.draft ?? ''
  const { count, chapters } = useMemo(() => summarize(markdown), [markdown])
  const documentPath = preview
    ? './examples/' + p.id + '.docx'
    : '/api/projects/' + encodeURIComponent(p.id) + '/document'
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 3000)
    return () => clearTimeout(timer)
  }, [feedback])

  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown)
      setFeedback('已复制到剪贴板')
    } catch {
      setFeedback('复制失败，请允许浏览器访问剪贴板。')
    }
  }

  async function downloadWord() {
    if (busy) return
    setBusy(true)
    try {
      const response = await projectFetch(documentPath)
      if (response.status === 409) {
        setFeedback((await response.json()).error)
        return
      }
      if (!response.ok) throw Error()
      const encoded = response.headers
        .get('content-disposition')
        ?.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      if (!encoded) throw Error()
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.download = decodeURIComponent(encoded)
      link.href = url
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch {
      setFeedback('Word 下载失败，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel results">
      <div className="result-bar">
        <div className="result-tabs" role="group" aria-label="查看内容">
          <button aria-pressed={!original} onClick={() => setOriginal(false)}>
            <ScrollText size={17} />
            生成结果
          </button>
          <button aria-pressed={original} onClick={() => setOriginal(true)}>
            <Paperclip size={17} />
            招标文件原文
          </button>
        </div>
        {!original && markdown && (
          <div className="result-actions">
            <button className="subtle" onClick={copy}>
              {feedback === '已复制到剪贴板' ? <Check size={16} /> : <Copy size={16} />}复制全文
            </button>
            <a
              className="primary"
              href={documentPath}
              download={preview ? p.name + '-投标技术方案.docx' : true}
              onClick={(event) => {
                if (preview) return
                event.preventDefault()
                void downloadWord()
              }}
              aria-busy={busy}
            >
              <Download size={16} />
              {busy ? '导出中…' : '下载Word文档'}
            </a>
          </div>
        )}
      </div>
      {feedback && (
        <div className="copy-feedback" role="status">
          {feedback}
        </div>
      )}
      {original ? (
        <Original project={p} />
      ) : markdown ? (
        <>
          <div className="result-stats">
            <span>
              <FileText />
              总字数 <b>{count.toLocaleString('zh-CN')}</b>
            </span>
            <span>
              <BookOpen />
              章节数 <b>{chapters.length}</b>
            </span>
            <span>
              <Clock3 />
              生成时间 <b>{p.completedAt ? time(p.completedAt) : '未记录'}</b>
            </span>
          </div>
          <ResultBody markdown={markdown} chapters={chapters} />
        </>
      ) : (
        <p className="original-file">此历史项目没有保存方案正文。</p>
      )}
    </section>
  )
}

export default function ProjectDetails(props: DetailProps) {
  const { project } = props
  return (
    <main className="project-page">
      <nav className="detail-nav">
        <a href="#/">
          <ArrowLeft size={17} />
          返回列表
        </a>
        {props.requireLogin && (
          <span className="demo-label">
            <Eye size={15} />
            {preview ? '示例数据' : '游客演示'}
          </span>
        )}
      </nav>
      <Info project={project} />
      {project.status === 'draft' && (
        <section className="panel draft-action">
          <p>
            {preview
              ? '这是示例草稿，可通过图书馆采购项目体验完整流程。'
              : props.requireLogin
                ? '这是示例草稿，登录后可以创建自己的标书。'
                : '完善项目信息并上传招标文件，即可生成技术方案。'}
          </p>
          {props.requireLogin ? (
            <button className="primary" onClick={props.requireLogin}>
              {preview ? '体验新建项目' : '生成标书'}
            </button>
          ) : (
            <a className="primary" href={'#/new/from/' + project.id}>
              新建相似项目
            </a>
          )}
        </section>
      )}
      {project.status === 'running' && <Progress {...props} />}
      {project.status === 'success' && <Results project={project} />}
      {(project.status === 'failed' || project.status === 'ready') && <Failure {...props} />}
    </main>
  )
}
