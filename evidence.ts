import type { Finding, Snapshot } from './contracts.ts'
import { diffEvidence } from './intake.ts'

// Index once per draft. This compares source coordinates, never the substance of a claim.
export function citationChecker(snapshot: Snapshot): (finding:Finding)=>boolean {
  const reject=()=>false
  if (!snapshot || !Array.isArray(snapshot.files) || !Array.isArray(snapshot.excluded)) return reject
  const files=new Map<string,string>()
  for(const file of snapshot.files) {
    if(!file || typeof file.path!=='string' || typeof file.text!=='string' || files.has(file.path)) return reject
    files.set(file.path,file.text)
  }
  const isDiff=snapshot.kind==='diff' || snapshot.patch!==undefined || snapshot.excluded.some(item=>
    typeof item==='string' && item.startsWith('Diff only:'))
  let ranges:ReturnType<typeof diffEvidence>['ranges']|undefined
  if(isDiff) {
    if(typeof snapshot.patch!=='string') return reject
    try {
      const original=diffEvidence(snapshot.patch)
      if(original.snapshot.digest!==snapshot.digest || original.snapshot.files.length!==files.size ||
          original.snapshot.files.some(file=>files.get(file.path)!==file.text)) return reject
      ranges=original.ranges
    } catch {return reject}
  }
  const indexed=new Map<string,string[]>()
  return finding=>{
    if(!finding || typeof finding.path!=='string' || !finding.path || typeof finding.quote!=='string'
      || /[\r\n]/.test(finding.quote) || !Number.isSafeInteger(finding.line) || finding.line<1) return false
    const {path,line,quote}=finding
    const text=files.get(path)
    if(text===undefined || (!ranges && !text)) return false
    if(ranges && !ranges.get(path)?.some(([first,last])=>line>=first && line<=last)) return false
    let lines=indexed.get(path)
    if(!lines) {
      lines=text.split(/\r\n?|\n/)
      if(!ranges && /[\r\n]$/.test(text)) lines.pop()
      indexed.set(path,lines)
    }
    return lines[line-1]===quote
  }
}

export function checkCitation(snapshot:Snapshot,finding:Finding):boolean {
  return citationChecker(snapshot)(finding)
}
