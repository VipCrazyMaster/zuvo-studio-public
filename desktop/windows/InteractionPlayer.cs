// A user-launched, macro-free companion. It only owns the read-only presentation
// it opened and renders the approved control rectangles, not a full slide replacement.
using System;
using System.IO;
using System.IO.Compression;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Reflection;
using System.Xml;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Widget {
    public int page {get;set;}
    public string id {get;set;}
    public int to {get;set;}
    public string caption {get;set;}
    public double x {get;set;} public double y {get;set;}
    public double w {get;set;} public double h {get;set;}
    public Dictionary<string, object> config {get;set;}
}
class Plan {
    public int version {get;set;} public int pages {get;set;}
    public Widget[] widgets {get;set;}
    public Widget[] links {get;set;}
}
class Owner : IWin32Window {
    public IntPtr Handle {get;set;}
}
class Player : Form {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int l,t,r,b; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window,out RECT rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    delegate bool WindowCallback(IntPtr h,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback,IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h,WindowCallback callback,IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int length);
    // PowerPoint exposes no HWND on SlideShowWindow in some Office versions.
    // Only accept a single newly created slide-show window belonging to Office.
    static HashSet<IntPtr> Slides() {
        var procs=new HashSet<int>();
        foreach(var p in System.Diagnostics.Process.GetProcessesByName("POWERPNT"))
            using(p)procs.Add(p.Id);
        var results=new HashSet<IntPtr>();
        WindowCallback inspect=(h,_)=>{
            uint id;GetWindowThreadProcessId(h,out id);
            if(procs.Contains((int)id)&&IsWindowVisible(h)) {
                var name=new StringBuilder(128);GetClassName(h,name,name.Capacity);
                if(name.ToString().Equals("screenClass",StringComparison.OrdinalIgnoreCase))results.Add(h);
            }
            return true;
        };
        EnumWindows((h,_)=>{
            uint id;GetWindowThreadProcessId(h,out id);
            if(procs.Contains((int)id)){inspect(h,IntPtr.Zero);EnumChildWindows(h,inspect,IntPtr.Zero);}
            return true;
        },IntPtr.Zero);
        return results;
    }
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    static readonly string Folder=AppDomain.CurrentDomain.BaseDirectory;
    static readonly JavaScriptSerializer JSON=new JavaScriptSerializer();
    static string Resource(string name) {
        using(var s=new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream(name),Encoding.UTF8))
            return s.ReadToEnd();
    }
    static string Code,Probe;
    static Plan Read(string file) {
        using(var zip=ZipFile.OpenRead(file)) {
            if(zip.Entries.Any(e=>e.FullName.EndsWith(".bin",StringComparison.OrdinalIgnoreCase) && e.FullName.IndexOf("vba",StringComparison.OrdinalIgnoreCase)>=0))
                throw new Exception("此放映器只接受无宏文稿。");
            var entry=zip.GetEntry("ppt/zuvo/interaction.xml");
            if(entry==null||entry.Length>2000000)throw new Exception("缺少 Studio 交互内容。请重新导出交互包。");
            var xml=new XmlDocument{XmlResolver=null};
            using(var stream=entry.Open())
            using(var reader=XmlReader.Create(stream,new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null}))
                xml.Load(reader);
            // Never execute code supplied by a presentation. Match the engine
            // against the local resources compiled into the player itself.
            if(xml.DocumentElement["runtime"].InnerText!=Convert.ToBase64String(Encoding.UTF8.GetBytes(Code)))
                throw new Exception("放映器与交互内容版本不一致，请用同一包里的文件。");
            var data=Encoding.UTF8.GetString(Convert.FromBase64String(xml.DocumentElement["data"].InnerText));
            var plan=JSON.Deserialize<Plan>(data);
            if(plan.version!=1||plan.widgets==null)throw new Exception("请重新导出交互包。");
            plan.widgets=plan.widgets.Concat(plan.links.Where(x=>x.caption!=null)).ToArray();
            foreach(var w in plan.widgets)if(w.page<1||w.page>plan.pages||
                (w.caption!=null?(w.to<1||w.to>plan.pages||w.w<80||w.h<30):(w.w<420||w.h<300))||
                w.x<0||w.y<0||w.x+w.w>1280.02||w.y+w.h>720.02)
                throw new Exception("组件位置超出画面。");
            return plan;
        }
    }
    readonly Timer pulse=new Timer{Interval=85};
    readonly List<Form> controls=new List<Form>();
    dynamic presentation,show;
    CoreWebView2Environment webEnv;
    Plan plan;
    IntPtr hwnd;
    int lastPage=0;
    int errors=0;
    bool reviewing,stopping,busy;
    readonly string file;
    Player(bool audit) {
        reviewing=audit;
        file=Path.Combine(audit?Environment.CurrentDirectory:Folder,"Presentation.pptx");
        Text="Zuvo · 交互放映";
        FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;Opacity=0;Width=1;Height=1;
        Shown+=async(s,e)=>{try{await Open();}catch(Exception x){Fail(x);}};
        pulse.Tick+=async(s,e)=>{if(busy||stopping)return;busy=true;try{await TickShow();errors=0;}
            catch(COMException){if(++errors>12)Close();}catch(Exception x){Fail(x);}finally{busy=false;}};
        FormClosed+=(s,e)=>{
            stopping=true;pulse.Stop();ClearWidgets();
            try{if(show!=null)show.View.Exit();}catch{}
            try{if(presentation!=null)presentation.Close();}catch{}
        };
    }
    void Fail(Exception x) {
        Environment.ExitCode=1;
        if(reviewing)File.WriteAllText("failure.txt",x.GetType().Name+" "+x.Message);
        else MessageBox.Show("交互放映未能启动。可直接打开同包的 HTML 放映。\n"+x.Message,"Zuvo Studio");
        Close();
    }
    async Task Open(){
        plan=Read(file);
        var type=Type.GetTypeFromProgID("PowerPoint.Application");
        if(type==null)throw new Exception("未检测到桌面 PowerPoint。");
        dynamic app=Activator.CreateInstance(type);
        foreach(dynamic existing in app.Presentations)
            if(String.Equals(existing.FullName,file,StringComparison.OrdinalIgnoreCase))throw new Exception("请先关闭这一份文稿，再打开交互放映器。");
        presentation=app.Presentations.Open(file,-1,0,0);
        if(presentation.Slides.Count!=plan.pages)throw new Exception("页面数量已变，请重新导出。");
        var profile=reviewing?Path.Combine(Environment.CurrentDirectory,"WebView"):Path.Combine(Path.GetTempPath(),"ZuvoPresentationView");
        webEnv=await CoreWebView2Environment.CreateAsync(null,profile);
        if(reviewing){
            var samples=new List<object>();
            var buttons=new List<object>();
            foreach(var w in plan.widgets){
                dynamic page=presentation.Slides[w.page];
                bool positioned=false;
                foreach(dynamic shape in page.Shapes)
                    if(Math.Abs(shape.Left-w.x*.75)<1 && Math.Abs(shape.Top-w.y*.75)<1 &&
                       Math.Abs(shape.Width-w.w*.75)<1 && Math.Abs(shape.Height-w.h*.75)<1)positioned=true;
                if(!positioned)throw new Exception("PowerPoint 组件位置不匹配。");
                using(var panel=PanelFor(w)) {
                    panel.Opacity=0;panel.Show();
                    var web=await Attach(panel,w);
                    if(w.caption!=null){
                        var caption=await web.ExecuteScriptAsync("document.querySelector('[data-departure] strong').textContent");
                        if(JSON.Deserialize<string>(caption)!=w.caption.Trim())throw new Exception("跳转标题不一致。");
                        buttons.Add(new {page=w.page,to=w.to});continue;
                    }
                    var result=await web.ExecuteScriptAsync(Probe+"(document.querySelector('[data-scenario]'))");
                    if(result=="null")throw new Exception("交互计算无响应。");
                    samples.Add(JSON.DeserializeObject(result));
                }
            }
            File.WriteAllText("review.json",JSON.Serialize(new{samples,buttons}),new UTF8Encoding(false));Close();return;
        }
        dynamic settings=presentation.SlideShowSettings;
        settings.ShowType=1;
        var before=Slides();
        show=settings.Run();
        for(int i=0;i<25;i++){
            var candidates=Slides();candidates.ExceptWith(before);
            if(candidates.Count==1){hwnd=candidates.First();break;}
            await Task.Delay(100);
        }
        if(!IsWindow(hwnd))throw new Exception("未能识别放映窗口。");
        pulse.Start();
    }
    Form PanelFor(Widget w){
        return new Form{FormBorderStyle=FormBorderStyle.None,ShowInTaskbar=false,
            AutoScaleMode=AutoScaleMode.None,StartPosition=FormStartPosition.Manual,
            BackColor=Color.FromArgb(191,224,219),Bounds=new Rectangle(0,0,(int)w.w,(int)w.h),Tag=w,
            Text=w.caption==null?"Zuvo · 利润试算":"Zuvo · 页面导航"};
    }
    async Task<WebView2> Attach(Form panel,Widget w) {
        var web=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=Color.Transparent};
        panel.Controls.Add(web);
        await web.EnsureCoreWebView2Async(webEnv);
        var core=web.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled=false;
        core.Settings.AreDevToolsEnabled=false;
        core.Settings.AreHostObjectsAllowed=false;
        core.Settings.IsZoomControlEnabled=false;
        core.NewWindowRequested+=(s,e)=>e.Handled=true;
        bool starting=true;
        core.NavigationStarting+=(s,e)=>{
            if(!starting || (e.Uri!="about:blank" && !e.Uri.StartsWith("data:text/html",StringComparison.OrdinalIgnoreCase)))e.Cancel=true;
            starting=false;
        };
        core.WebMessageReceived+=(s,e)=>{
            if(show==null||stopping)return;
            try{
                var key=e.TryGetWebMessageAsString();
                if(key=="Escape")Close();
                if(key=="next"&&w.caption!=null&&(int)show.View.Slide.SlideIndex==w.page)show.View.GotoSlide(w.to);
                if(key=="PageDown")show.View.Next();
                if(key=="PageUp")show.View.Previous();
            }catch{}
        };
        string arg=Convert.ToBase64String(Encoding.UTF8.GetBytes(JSON.Serialize(w.caption==null?(object)w.config:w.caption)));
        string mount=w.caption==null?"renderScenario(document.body,arg);":
            "const dock=renderDeparture(document.body,arg);dock.querySelector('button').onclick=()=>flyDeparture(dock,()=>chrome.webview.postMessage('next'));";
        var ready=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        core.NavigationCompleted+=(s,e)=>ready.TrySetResult(e.IsSuccess);
        web.NavigateToString("<!doctype html><meta charset=utf-8><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style><body><script>"+
            Code+"\nconst arg=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('"+arg+"'),c=>c.charCodeAt(0))));"+mount+
            "addEventListener('keydown',e=>{if(['PageDown','PageUp','Escape'].includes(e.key))chrome.webview.postMessage(e.key)},true);</script>");
        if(await Task.WhenAny(ready.Task,Task.Delay(12000))!=ready.Task)throw new Exception("交互控件加载超时。");
        if(!await ready.Task)throw new Exception("WebView2 未能打开本地控件。");
        return web;
    }
    void ClearWidgets(){foreach(var w in controls)w.Dispose();controls.Clear();}
    void Place(Form panel){
        RECT r;var pos=new Point(0,0);
        if(!GetClientRect(hwnd,out r)||!ClientToScreen(hwnd,ref pos))return;
        var w=(Widget)panel.Tag;
        double scale=Math.Min(r.r/1280.0,r.b/720.0);
        var bounds=new Rectangle(pos.X+(int)Math.Round((r.r-1280*scale)/2+w.x*scale),
            pos.Y+(int)Math.Round((r.b-720*scale)/2+w.y*scale),
            (int)Math.Round(w.w*scale),(int)Math.Round(w.h*scale));
        if(panel.Bounds==bounds && panel.Region!=null)return;
        panel.Bounds=bounds;
        float width=panel.Width,height=panel.Height,diameter=Math.Min(width*.14f,height*.18f);
        using(var outline=new GraphicsPath()) {
            if(w.caption!=null)outline.AddPolygon(new[]{
                new PointF(.09f*width,0),new PointF(.98f*width,0),new PointF(width,.09f*height),
                new PointF(.92f*width,.92f*height),new PointF(.89f*width,height),new PointF(.01f*width,height),
                new PointF(0,.89f*height),new PointF(.07f*width,.1f*height)});
            else{
                outline.AddArc(0,0,diameter,diameter,180,90);
                outline.AddArc(width-diameter,0,diameter,diameter,270,90);
                outline.AddArc(width-diameter,height-diameter,diameter,diameter,0,90);
                outline.AddArc(0,height-diameter,diameter,diameter,90,90);
                outline.CloseFigure();
            }
            panel.Region=new Region(outline);
        }
    }
    async Task TickShow(){
        if(!IsWindow(hwnd)){Close();return;}
        var top=GetAncestor(hwnd,2);
        if(IsIconic(top)||!IsWindowVisible(hwnd)){foreach(var p in controls)p.Hide();return;}
        int n=show.View.Slide.SlideIndex;
        if(n!=lastPage){
            ClearWidgets();lastPage=n;
            foreach(var w in plan.widgets.Where(v=>v.page==n)){
                var panel=PanelFor(w);Place(panel);panel.Opacity=0;
                controls.Add(panel);
                panel.Show(new Owner{Handle=top});
                await Attach(panel,w);
                if(!IsWindow(hwnd)||stopping)return;
                if((int)show.View.Slide.SlideIndex!=n){ClearWidgets();lastPage=0;return;}
                panel.Opacity=1;
            }
        }
        foreach(var panel in controls){Place(panel);if(!panel.Visible)panel.Show();}
    }
    [STAThread] static void Main(string[] args) {
        try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
        Application.EnableVisualStyles();
        Code=Resource("runtime.js");Probe=Resource("probe.js");
        Application.Run(new Player(args.Length==1&&args[0]=="--review"));
    }
}
