import json,sys
src,dst=sys.argv[1],sys.argv[2]
START,END,FPS=6.833,10.833,20
SPAN=END-START

def parse(s):
    t0,v0=s[0],s[1];segs=[];i=2
    while i<len(s):
        typ=s[i]
        if typ==1 and i+6<len(s):
            x1,y1,x2,y2,t1,v1=s[i+1:i+7]
            segs.append((1,t0,t1,v0,v1,x1,y1,x2,y2));t0,v0=t1,v1;i+=7
        elif i+2<len(s):
            t1,v1=s[i+1],s[i+2]
            segs.append((0,t0,t1,v0,v1,0,0,0,0));t0,v0=t1,v1;i+=3
        else:break
    return segs

def bez(a,b,c,e,u):
    m=1-u;return m*m*m*a+3*m*m*u*b+3*m*u*u*c+u*u*u*e

def sample(segs,t):
    for typ,t0,t1,v0,v1,x1,y1,x2,y2 in segs:
        if t1<=t0:continue
        if t<t0-1e-6 or t>t1+1e-6:continue
        if typ==1:
            lo,hi=0.,1.
            for _ in range(30):
                u=(lo+hi)/2
                if bez(t0,x1,x2,t1,u)<t:lo=u
                else:hi=u
            return bez(v0,y1,y2,v1,(lo+hi)/2)
        return v0+(v1-v0)*(t-t0)/(t1-t0)
    return segs[-1][4]

def smoother(u):
    return u*u*u*(u*(u*6-15)+10)

d=json.load(open(src,encoding='utf-8'))
n=int(round(SPAN*FPS))
maxcomp=0
for c in d['Curves']:
    segs=parse(c['Segments'])
    if not segs:
        c['Segments']=[0.0,0.0,2,0.0,0.0];continue
    vals=[sample(segs,START+i/FPS) for i in range(n+1)]
    first,last=vals[0],vals[-1]
    delta=last-first
    maxcomp=max(maxcomp,abs(delta))
    out=[0.0,first,2,0.0,first]
    for i in range(1,n+1):
        t=round(i/FPS,5)
        s=smoother(i/n)
        v=vals[i]-delta*s
        out.extend([0,t,v])
    c['Segments']=out
d['Meta']['Duration']=round(SPAN,3)
d['Meta']['Name']='idle_loop_smooth'
pc=sum(len(c['Segments']) for c in d['Curves'])
sc=sum((len(c['Segments'])-2)//3+2 for c in d['Curves'])
d['Meta']['TotalPointCount']=pc
d['Meta']['TotalSegmentCount']=sc
json.dump(d,open(dst,'w',encoding='utf-8'),ensure_ascii=False,separators=(',',':'))
print(f'{dst}: {SPAN}s, {n}采样点/曲线, 最大补偿={maxcomp:.1f}, seg={sc}')
