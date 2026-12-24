// Runs inside the two-document Wizard. Closing unmounts the observer, never the worker.
export function useGeneration() {
  const activeJob = (0, react.useRef)()
  const [notice, setNotice] = (0, react.useState)('')
  const plan = deck ? photoPlan(deck.pages, doc, project.name) : []
  const sceneLabel = deck?.pages[0] && !pending(deck.pages[0]) ? heading(deck.pages[0]) || project.name : project.name
  const replacements = plan.filter(j => j.replace && chosen.includes(j.index)).length
  async function observe(job) {
    if (!job) throw new Error('没有收到任务信息。请回工作台查进度，勿重复提交。')
    const images = job.kind === 'photos'
    while (alive.current) {
      activeJob.current = job
      setNotice(job.message)
      if (images) {
        setBatch({total:job.total,completed:job.completed,page:job.page,label:'后台配图',checking:!job.page})
        setHalt(!!job.stopRequested)
      }
      if (job.status !== 'running') break
      setStage(images ? 'drawing' : 'writing')
      await new Promise(resolve=>setTimeout(resolve,2500))
      if (!alive.current) return
      const result = await request(apiUrl(id, 'api/jobs/'+job.id, doc))
      if (!result.job || result.document !== doc) throw new Error('无法确认当前任务。')
      job = result.job
    }
    if (!alive.current) return
    refresh()
    const next = await readDeck(id, doc)
    if (!alive.current) return
    setDeck(next)
    if (job.status !== 'succeeded' && job.status !== 'stopped') throw new Error(job.message)
    if (job.revision && next.revision !== job.revision) throw new Error('稿件已有更新，请重新打开核对。')
    if (images) setStage('done')
    else showPlan(next)
  }
  async function begin(images) {
    if (!deck || busy.current || (!images && (!validCount(Number(count)) || existing && !confirmed))) return
    const items = images ? plan.filter(j=>j.available && chosen.includes(j.index)).map(j=>({
      targetPage:j.index, orientation:j.orientation, scene:scenes[j.index]?.trim()?photoScene(scenes[j.index]):j.scene
    })) : []
    if (images && !items.length) return
    const previous = deck.job
    let acknowledge
    if (previous && (previous.status==='interrupted' || previous.kind===(images?'photos':'content'))) {
      if (!confirm(previous.message+' 请先检查已有成果和扣费。确认新建一次可能付费的任务？')) return
      acknowledge=previous.id
    }
    busy.current=true
    activeJob.current=undefined
    setError('')
    setNotice('正在提交…')
    setStage(images?'drawing':'writing')
    if (images) setBatch({total:items.length,completed:0,page:items[0].targetPage+1,label:'核对项目',checking:true})
    try {
      await checkProject()
      if (!alive.current) return
      const requestId=crypto.randomUUID()
      const result = images
        ? await request(apiUrl(id,'api/jobs/photos',doc),{items,expectedRevision:deck.revision,requestId,acknowledge})
        : await request('/study-photo-deck/enter',{projectId:id,document:doc,paper:student?paper:undefined,
            pages:Number(count),focus,revision:deck.revision,requestId,acknowledge},20000)
      if (!alive.current) return
      refresh()
      await observe(result.job)
    } catch(e) {
      if (alive.current) {
        setError(message(e)+' 请在工作台查进度并核对扣费，不要重复提交。')
        setStage('return')
        refresh()
      }
    } finally { busy.current=false }
  }
  const write=()=>begin(false)
  const draw=()=>begin(true)
  async function haltBatch(){
    const job=activeJob.current
    if (!job || job.kind!=='photos') return
    try{
      const result=await request(apiUrl(id,'api/jobs/'+job.id+'/stop',doc),{})
      if (alive.current) setHalt(!!result.job?.stopRequested)
    }catch{if(alive.current) setError('尚未确认停止，请核对进度。')}
  }
  return { activeJob, notice, plan, sceneLabel, replacements, write, draw, observe, haltBatch }
}
