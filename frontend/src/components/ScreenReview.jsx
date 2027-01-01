import React, { useEffect, useRef, useState } from 'react';

export default function ScreenReview({ token, onUse }) {
  const dialog = useRef(null);
  const pending = useRef(null);
  const [image, setImage] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [file, setFile] = useState(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setImage(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => () => pending.current?.abort(), []);
  function clear() {
    pending.current?.abort();
    pending.current = null;
    setFile(null); setImage(''); setAnswer(''); setBusy(false); setMessage('');
  }
  useEffect(() => { clear(); dialog.current?.close(); }, [token]);
  async function analyze() {
    if (!token || !file || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true); setMessage('Sending this image for analysis…');
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      if (request.signal.aborted) return;
      const res = await fetch('/api/perception/vision', {
        method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ source: 'upload', imageBase64: data })
      });
      const result = await res.json();
      if (!res.ok || result.error || !result.description) throw new Error();
      if (!request.signal.aborted) { setAnswer(result.description); setMessage('Review the description before using it.'); }
    } catch {
      if (!request.signal.aborted) setMessage('Analysis unavailable. Check your sign-in and try again.');
    } finally {
      if (pending.current === request) { pending.current = null; setBusy(false); }
    }
  }
  return <div data-no-voice-enable="true" onClick={e => e.stopPropagation()}>
    <button type="button" onClick={() => dialog.current.showModal()} style={{color:'inherit',fontSize:13,padding:'6px 12px'}}>Review a screenshot</button>
    <dialog ref={dialog} aria-label="Review a screenshot" onClose={clear} onCancel={clear}
      style={{margin:'auto',background:'#111426',color:'white',border:'1px solid #7775af',borderRadius:20,width:'min(92vw,480px)',maxHeight:'85dvh',padding:24,lineHeight:1.5}}>
      <h2>Review a screenshot</h2>
      <p>Choose a PNG or JPEG up to 3 MB. Hide private details first. Only the image you approve goes to Cubiqo and OpenAI for analysis. No live screen access.</p>
      {!token ? <p>Sign in to Cubiqo to analyze an image.</p> :
      <input key={file?.name || 'empty'} aria-label="Choose screenshot" disabled={busy} type="file" accept="image/png,image/jpeg" onChange={e=>{
        const chosen=e.target.files?.[0]; clear();
        if (!chosen) return;
        if (!['image/png','image/jpeg'].includes(chosen.type) || chosen.size > 3000000) setMessage('Select a PNG or JPEG up to 3 MB.');
        else setFile(chosen);
      }}/>}
      {image && <img src={image} alt="Selected screenshot preview" style={{maxHeight:'35vh',maxWidth:'100%',margin:'12px auto'}}/>}
      <p role="status">{message}</p>
      {busy && <p>Cancel stops waiting. An image already sent may still be processed.</p>}
      {answer && <p style={{overflowWrap:'anywhere'}}>{answer}</p>}
      <button type="button" style={{padding:12}} onClick={()=>{clear();dialog.current.close();}}>Cancel</button>
      {answer ? <button type="button" onClick={()=>{onUse(answer);dialog.current.close();}}>Add description to draft</button> :
        image && <button type="button" disabled={busy} style={{padding:12,color:'#bebaff'}} onClick={analyze}>Send for analysis</button>}
    </dialog>
  </div>;
}
