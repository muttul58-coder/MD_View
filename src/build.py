import re,base64,os
b="node_modules/"
t=open('src/head.html').read()+open('src/app.js').read()
r=lambda p:open(b+p).read().replace('</script','<\\/script')
nomap=lambda s:re.sub(r'//# sourceMappingURL=\S+','',s)
kcss=open(b+'katex/dist/katex.min.css').read()
def font(m):
    f=m.group(1)
    d=base64.b64encode(open(b+'katex/dist/fonts/'+f+'.woff2','rb').read()).decode()
    return 'src:url(data:font/woff2;base64,'+d+') format("woff2")'
kcss=re.sub(r'src:url\(fonts/([\w-]+)\.woff2\) format\("woff2"\)(?:,url\([^)]*\) format\("[^"]*"\))*',font,kcss)
assert 'url(fonts' not in kcss
for k,v in {'/*HLLIGHT*/':r('@highlightjs/cdn-assets/styles/github.min.css'),
 '/*HLDARK*/':r('@highlightjs/cdn-assets/styles/github-dark.min.css'),
 '/*KATEXCSS*/':kcss,
 '/*MARKED*/':nomap(r('marked/lib/marked.umd.js')),
 '/*PURIFY*/':nomap(r('dompurify/dist/purify.min.js')),
 '/*HLJS*/':r('@highlightjs/cdn-assets/highlight.min.js'),
 '/*KATEXJS*/':nomap(r('katex/dist/katex.min.js')),
 '/*MERMAID*/':nomap(r('mermaid/dist/mermaid.min.js'))}.items():
    assert t.count(k)==1,k; t=t.replace(k,lambda m=None:v) if False else t.replace(k,v)
open('MD에디터.html','w').write(t)
open('index.html','w').write(t)  # GitHub Pages 첫 화면
print(len(t)/1e6,'MB')
