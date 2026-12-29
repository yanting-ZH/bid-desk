import { useRef, useState, type FormEvent } from 'react'
import { Check, CloudUpload, FileText, Plus, RefreshCw, Sparkles, X } from 'lucide-react'
import { extension, formatSize, type Basics, type Project, type Submission } from './projects'
import { collect, type Collection } from './adp'
import { walkthrough } from './preview'
import './create.css'

const defaultRequirements = `请根据招标文件中的采购需求和评分标准，生成投标技术方案初稿。

具体要求：
1. 优先覆盖招标文件中的技术评分项
2. 先生成框架，再填充正文
3. 使用正式、专业的商务语言
4. 章节之间保持逻辑一致，避免重复
5. 缺少资质、案例、人员信息时，明确标记"待人工补充"
6. 禁止编造企业资质、客户案例、合同金额
7. 本次生成结果为初稿，需人工审核后使用`

const shortcuts = {
  覆盖评分项: '逐项响应技术评分标准，列明对应的方案章节和验收依据。',
  禁止虚构: '禁止虚构资质、案例或合同金额，缺失内容标明“待人工补充”。',
  正式语言: '使用正式、严谨的商务语言，统一专业术语。',
  实施计划: '补充实施计划，明确各阶段任务、里程碑和交付成果。',
  风险控制: '说明项目风险、预防措施及应急处理方案。',
}
const steps = ['填写基本信息', '上传招标文件', '设置生成要求']
const extensions = ['pdf', 'doc', 'docx', 'txt']
const maxSize = 20 * 1024 * 1024

function FilePicker({
  file,
  onChange,
  error,
  setError,
}: {
  file: File | null
  onChange: (file: File | null) => void
  error: string
  setError: (message: string) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  function select(files: FileList | null) {
    if (!files?.length) return
    const next = files[0]
    if (files.length !== 1) return setError('请一次选择一份招标文件。')
    if (!extensions.includes(extension(next)))
      return setError('仅支持 PDF、Word（.doc、.docx）或 TXT 文件。')
    if (next.size > maxSize) return setError('文件大小不能超过 20 MB，请重新选择。')
    if (!next.size) return setError('文件内容为空，请重新选择。')
    onChange(next)
    setError('')
  }

  return (
    <>
      <input
        hidden
        type="file"
        ref={picker}
        accept=".pdf,.doc,.docx,.txt"
        aria-label="上传招标文件"
        onChange={(event) => {
          select(event.currentTarget.files)
          event.currentTarget.value = ''
        }}
      />
      <div
        className={'dropzone' + (dragging ? ' dragging' : '')}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          select(event.dataTransfer.files)
        }}
      >
        {file ? (
          <div className="selected-file">
            <FileText size={42} strokeWidth={1.5} />
            <strong>{file.name}</strong>
            <span>
              {formatSize(file.size)} · {extension(file).toUpperCase()}
            </span>
            <div>
              <button type="button" className="subtle" onClick={() => picker.current?.click()}>
                <RefreshCw size={15} />
                重新上传
              </button>
              <button
                type="button"
                className="subtle remove"
                onClick={() => {
                  onChange(null)
                  setError('')
                }}
              >
                <X size={16} />
                移除
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="pick-file" onClick={() => picker.current?.click()}>
            <CloudUpload size={44} strokeWidth={1.6} />
            <strong>
              将招标文件拖到这里，或<span>点击选择文件</span>
            </strong>
            <span>支持 PDF、Word（.doc / .docx）、TXT，最大 20 MB</span>
          </button>
        )}
      </div>
      {error && (
        <p role="alert">
          {error}
          {file && '已保留原文件。'}
        </p>
      )}
    </>
  )
}

export default function CreateProject({
  onCreate,
  previous,
}: {
  previous?: Project
  onCreate: (data: Submission) => Promise<void>
}) {
  const [step, setStep] = useState(0)
  const [info, setInfo] = useState<Basics>({
    name: previous?.name ?? '',
    bidder: previous?.bidder ?? '',
    deadline: previous?.deadline.slice(0, 10) ?? '',
    owner: previous?.owner ?? '',
    notes: previous?.notes ?? '',
  })
  const [file, setFile] = useState<File | null>(null)
  const [collection, setCollection] = useState<Collection>()
  const [collectError, setCollectError] = useState('')
  const [collecting, setCollecting] = useState(false)
  const [requirements, setRequirements] = useState(previous?.requirements || defaultRequirements)
  const [showErrors, setShowErrors] = useState(false)
  const [fileError, setFileError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const count = Array.from(requirements.replace(/\s/g, '')).length

  async function askForFiles() {
    if (collecting || collection) return
    setCollecting(true)
    setCollectError('')
    try {
      setCollection(await collect())
    } catch (error) {
      setCollectError(error instanceof Error ? error.message : '获取资料要求失败。')
    } finally {
      setCollecting(false)
    }
  }

  function field(key: keyof Basics) {
    return {
      readOnly: !!walkthrough,
      value: info[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setInfo({ ...info, [key]: event.target.value })
      },
    }
  }

  function move(to: number) {
    setShowErrors(false)
    setSaveError('')
    setFileError('')
    setStep(to)
    window.scrollTo(0, 0)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setShowErrors(true)
    if (step === 0) {
      const invalidField = (['name', 'bidder'] as const).find((key) => !info[key].trim())
      if (invalidField) {
        document.getElementById(invalidField)?.focus()
        return
      }
      move(1)
      if (!walkthrough) void askForFiles()
      return
    }
    if (walkthrough) {
      if (step === 1) move(2)
      else location.hash = '/project/' + walkthrough.id
      return
    }
    if (!file) {
      setFileError(fileError || '请先上传招标文件。')
      return
    }
    if (!collection) return
    if (step === 1) {
      move(2)
      return
    }
    if (count < 50) {
      editor.current?.focus()
      return
    }
    setSaving(true)
    try {
      await onCreate({
        name: info.name.trim(),
        bidder: info.bidder.trim(),
        owner: info.owner.trim(),
        deadline: info.deadline,
        notes: info.notes.trim(),
        file,
        requirements,
        conversationId: collection.conversationId,
      })
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '项目保存失败，请稍后重试。')
      setSaving(false)
    }
  }

  function insert(content: string) {
    const input = editor.current!
    const before = requirements.slice(0, input.selectionEnd)
    const after = requirements.slice(input.selectionEnd)
    const prefix = before && !before.endsWith('\n') ? '\n' : ''
    const suffix = after && !after.startsWith('\n') ? '\n' : ''
    const next = before + prefix + content + suffix
    setRequirements(next + after)
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(next.length, next.length)
      if (!after) input.scrollTop = input.scrollHeight
    })
  }

  return (
    <main className="creation">
      <div className="creation-title">
        <h1>新建项目</h1>
        <span aria-live="polite">
          步骤 <b>{step + 1}/3</b>
        </span>
      </div>
      <form className="wizard" onSubmit={submit} noValidate>
        <ol className="steps" aria-label="创建进度">
          {steps.map((label, index) => (
            <li
              key={label}
              aria-current={step === index ? 'step' : undefined}
              className={step === index ? 'active' : step > index ? 'done' : ''}
            >
              <span>{step > index ? <Check size={16} /> : index + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        <div className="step-content" key={step}>
          {walkthrough && step === 0 && (
            <div className="collection">
              <strong>体验创建流程</strong>
              <p>
                我们已填好一份虚构的图书馆采购项目。点击「下一步」查看示例招标文件，无需输入真实信息。
              </p>
            </div>
          )}
          {step === 0 && (
            <div className="basics">
              {(['name', 'bidder'] as const).map((key) => {
                const label = key === 'name' ? '项目名称' : '招标单位'
                const invalid = showErrors && !info[key].trim()
                return (
                  <label key={key} className="wide">
                    <span>
                      {label}
                      <i>*</i>
                    </span>
                    <input
                      {...field(key)}
                      id={key}
                      required
                      aria-invalid={invalid}
                      placeholder={
                        key === 'name' ? '例如：XX市智慧城管平台建设项目' : '请输入招标单位全称'
                      }
                    />
                    {invalid && <small role="alert">{label}不能为空</small>}
                  </label>
                )
              })}
              <label>
                <span>截标日期</span>
                <input type="date" {...field('deadline')} />
              </label>
              <label>
                <span>负责人</span>
                <input {...field('owner')} placeholder="请输入负责人姓名（选填）" />
              </label>
              <label className="wide">
                <span>备注</span>
                <textarea
                  {...field('notes')}
                  rows={4}
                  placeholder="补充项目背景或其他说明（选填）"
                />
              </label>
            </div>
          )}
          {step === 1 && walkthrough && (
            <>
              <div className="collection">
                <strong>招标文件节选</strong>
                <p>{walkthrough.originalExcerpt}</p>
              </div>
              <div className="dropzone">
                <div className="selected-file">
                  <FileText size={42} strokeWidth={1.5} />
                  <strong>{walkthrough.fileName}</strong>
                  <span>已选用示例文件 · 公开演示不接收上传</span>
                </div>
              </div>
            </>
          )}
          {step === 1 && !walkthrough && (
            <>
              <div className="collection" aria-live="polite">
                {collecting && <span>正在向腾讯 ADP 获取资料要求…</span>}
                {collectError && (
                  <div role="alert">
                    {collectError}
                    <button className="subtle" type="button" onClick={askForFiles}>
                      重新获取
                    </button>
                  </div>
                )}
                {collection && (
                  <>
                    <strong>AI 资料要求</strong>
                    <p>{collection.message}</p>
                    <small>
                      支持类型　
                      {collection.supportedFileTypes
                        .map((type) => (type === 'DOCUMENT' ? '文档' : type))
                        .join('、')}
                      　最多 {collection.maxFileCount} 份
                    </small>
                  </>
                )}
              </div>
              <FilePicker
                file={file}
                onChange={setFile}
                error={fileError}
                setError={setFileError}
              />
            </>
          )}
          {step === 2 && (
            <>
              <label className="requirements">
                <span>
                  生成要求<i>*</i>
                  <small>至少 50 字 · 当前 {count} 字</small>
                </span>
                <textarea
                  ref={editor}
                  readOnly={!!walkthrough}
                  value={requirements}
                  rows={11}
                  required
                  onChange={(event) => setRequirements(event.target.value)}
                  aria-invalid={showErrors && count < 50}
                />
              </label>
              {showErrors && count < 50 && (
                <p role="alert">生成要求至少 50 个字，还需 {50 - count} 个字。</p>
              )}
              <div className="shortcuts">
                <span>快捷插入</span>
                {Object.entries(shortcuts).map(([tag, content]) => (
                  <button key={tag} type="button" onClick={() => insert(content)}>
                    <Plus size={14} />
                    {tag}
                  </button>
                ))}
              </div>
              <p className="local-note">
                {walkthrough
                  ? '可以点击上方标签体验快捷插入。演示将展示预先编写的方案，不会调用 AI 或保存修改。'
                  : '提交后，服务器将通过 10 分钟有效的签名链接向腾讯 ADP 提供文件，并发送上述生成要求。'}
              </p>
            </>
          )}
          {saveError && <p role="alert">{saveError}</p>}
        </div>
        <div className="wizard-actions">
          <a href="#/">取消</a>
          <button
            type="button"
            className="previous"
            disabled={step === 0 || saving}
            onClick={() => move(step - 1)}
          >
            上一步
          </button>
          <button
            type="submit"
            className="primary"
            disabled={saving || (step === 1 && !collection && !walkthrough)}
          >
            {step === 2 && <Sparkles size={16} />}
            {saving
              ? '正在保存…'
              : step === 2
                ? walkthrough
                  ? '查看示例方案'
                  : '提交并生成'
                : '下一步'}
          </button>
        </div>
      </form>
    </main>
  )
}
