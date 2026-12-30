// Deterministic, offline Word document rendering. No executable content,
// remote fetches, templates, or model-selected paths. Only verified Markdown
// from the task manager should be passed to this renderer.
import { isIP } from 'node:net';

const MAX_MARKDOWN = 64 * 1024;
const NS = 'http://schemas.openxmlformats.org';
const REL = NS + '/officeDocument/2006/relationships';
const W = NS + '/wordprocessingml/2006/main';
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const plain = s => s.replace(/\\([\\!\x60*_{}[\]<>#|~&().])/gu,'$1');

function publicURL(value) {
  if (value.length > 2048 || /[\s<>\\]/u.test(value)) throw Error('unsafe_source');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      isIP(url.hostname) || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(url.hostname) ||
      /\.(?:localhost|local|internal|invalid|test|onion|home|lan)$/i.test(url.hostname)) throw Error('unsafe_source');
  return url.href;
}

const crcTable = Uint32Array.from({length:256}, (_,i) => {
  let c = i;
  for(let n=0;n<8;n++) c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);
  return c>>>0;
});
function crc32(data) {
  let c=0xffffffff;
  for(const b of data)c=crcTable[(c^b)&255]^(c>>>8);
  return (c^0xffffffff)>>>0;
}
function zip(entries) {
  let offset=0;
  const local=[], central=[];
  for(const [path, value] of entries) {
    const name=Buffer.from(path), data=Buffer.from(value), crc=crc32(data);
    const h=Buffer.alloc(30), c=Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50,0); h.writeUInt16LE(20,4);
    h.writeUInt16LE(0x21,12); h.writeUInt32LE(crc,14);
    h.writeUInt32LE(data.length,18);h.writeUInt32LE(data.length,22);h.writeUInt16LE(name.length,26);
    c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);
    c.writeUInt16LE(0x21,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(data.length,20);
    c.writeUInt32LE(data.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
    local.push(h,name,data);central.push(c,name);offset+=h.length+name.length+data.length;
  }
  const directory=Buffer.concat(central), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}

export function renderResearchDocx(markdown) {
  if(typeof markdown!=='string'||!markdown.startsWith('# ')||Buffer.byteLength(markdown)>MAX_MARKDOWN||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(markdown)) throw Error('invalid_markdown');
  const links=new Map();
  const run=s=>'<w:r><w:t xml:space="preserve">'+escape(plain(s))+'</w:t></w:r>';
  function paragraph(line,style) {
    let content='', at=0;
    for(const match of line.matchAll(/\[(\d{1,2})\]\(<([^>]+)>\)/gu)) {
      const url=publicURL(match[2]);
      if(!links.has(url)) {
        if(links.size>=12) throw Error('too_many_sources');
        links.set(url,'rIdLink'+(links.size+1));
      }
      content+=run(line.slice(at,match.index));
      content+='<w:hyperlink r:id="'+links.get(url)+'"><w:r><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr><w:t>['+match[1]+']</w:t></w:r></w:hyperlink>';
      at=match.index+match[0].length;
    }
    content+=run(line.slice(at));
    return '<w:p>'+ (style?'<w:pPr><w:pStyle w:val="'+style+'"/></w:pPr>':'')+content+'</w:p>';
  }
  const body=markdown.split(/\r?\n/u).filter(l=>l.trim()).map(line=>{
    if(line.startsWith('# '))return paragraph(line.slice(2),'Title');
    if(line.startsWith('## '))return paragraph(line.slice(3),'Heading1');
    return paragraph(line.startsWith('- ')?'• '+line.slice(2):line,'');
  }).join('');
  if(links.size<2)throw Error('missing_sources');
  const doc=xml+'<w:document xmlns:w="'+W+'" xmlns:r="'+REL+'"><w:body>'+body+'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>';
  const styles=xml+'<w:styles xmlns:w="'+W+'"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="280" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:after="300"/></w:pPr><w:rPr><w:b/><w:sz w:val="38"/><w:color w:val="172B4D"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="140"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="172B4D"/></w:rPr></w:style></w:styles>';
  const relationships=xml+'<Relationships xmlns="'+NS+'/package/2006/relationships"><Relationship Id="rIdStyles" Type="'+REL+'/styles" Target="styles.xml"/>'+[...links].map(([url,id])=>'<Relationship Id="'+id+'" Type="'+REL+'/hyperlink" Target="'+escape(url)+'" TargetMode="External"/>').join('')+'</Relationships>';
  const packageRels=xml+'<Relationships xmlns="'+NS+'/package/2006/relationships"><Relationship Id="rId1" Type="'+REL+'/officeDocument" Target="word/document.xml"/></Relationships>';
  const contentTypes=xml+'<Types xmlns="'+NS+'/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
  return zip([['[Content_Types].xml',contentTypes],['_rels/.rels',packageRels],['word/document.xml',doc],['word/styles.xml',styles],['word/_rels/document.xml.rels',relationships]]);
}
