import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderResearchDocx} from './research-docx.mjs';
const report='# Public libraries & learning\n\nFirst fact with \\<markup\\> [1](<https://example.org/research?a=1&b=2>).\n\nSecond fact 🗂️ [2](<https://docs.example.org/guide>).\n\n## Sources\n\n- [1](<https://example.org/research?a=1&b=2>) Example A\n- [2](<https://docs.example.org/guide>) Example B\n';

function entries(buf) {
  const result=new Map();let i=0;
  while(buf.readUInt32LE(i)===0x04034b50) {
    const size=buf.readUInt32LE(i+18), n=buf.readUInt16LE(i+26), e=buf.readUInt16LE(i+28);
    const name=buf.subarray(i+30,i+30+n).toString();
    const at=i+30+n+e;
    result.set(name,buf.subarray(at,at+size).toString());
    i=at+size;
  }
  assert.equal(buf.readUInt32LE(i),0x02014b50);
  const end=buf.length-22;
  assert.equal(buf.readUInt32LE(end),0x06054b50);
  assert.equal(buf.readUInt16LE(end+10),result.size);
  assert.equal(buf.readUInt32LE(end+16),i);
  return result;
}
test('deterministic DOCX with plain escaped text and clickable citations',()=>{
  const bytes=renderResearchDocx(report);
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepEqual(bytes,renderResearchDocx(report));
  const files=entries(bytes);
  assert.equal(files.size,5);
  assert.match(files.get('[Content_Types].xml'),/wordprocessingml.document.main/);
  const doc=files.get('word/document.xml');
  assert.match(doc,/Public libraries &amp; learning/);
  assert.match(doc,/&lt;markup&gt;/);
  assert.match(doc,/Second fact 🗂️/u);
  assert.match(doc,/<w:hyperlink r:id="rIdLink1">/);
  assert.match(doc,/<w:pStyle w:val="Heading1"\/>/);
  const rel=files.get('word/_rels/document.xml.rels');
  assert.match(rel,/https:\/\/example.org\/research\?a=1&amp;b=2/);
  assert.equal((rel.match(/TargetMode="External"/g)||[]).length,2);
  assert.equal(files.has('word/vbaProject.bin'),false);
});
test('unsafe links and non-documents fail closed',()=>{
  for(const url of ['http://example.org/','https://127.0.0.1/','https://localhost/','https://x.local/','https://user:pass@example.org/','https://example.org:1234/','javascript:alert(1)','file:///etc/passwd']){
    assert.throws(()=>renderResearchDocx(report.replaceAll('https://docs.example.org/guide',url)));
  }
  assert.throws(()=>renderResearchDocx('# no evidence\n'));
  assert.throws(()=>renderResearchDocx(report+'\u0000'));
  assert.throws(()=>renderResearchDocx(report+'x'.repeat(65536)));
});
