// G25 experiment. This window lives on the existing Tao message loop.
// No child WebView, permanent render thread, file access or separate data store.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <objidl.h>
#include <gdiplus.h>
#include <dwmapi.h>
#include <cmath>
#include <cstdint>
#include <algorithm>
#include <cwchar>

namespace {
using namespace Gdiplus;
using Time = int64_t;
struct Line {
    WCHAR title[96], place[64];
    Time start, end;
};
struct Snapshot {
    Line rows[10];
    int count, minutes, dark, reduce, clarity, alerts;
    Time focus;
    int paused;
};
static_assert(sizeof(Line)==336 && sizeof(Snapshot)==3400);
constexpr int HOME_ID=41, FOLD_ID=42, MOTION=1, CLOCK_TICK=2;
constexpr float Width=320, Header=44, Row=30;
constexpr WCHAR ClassName[]=L"Mimo.Native.G25";
HWND win=nullptr, homeButton=nullptr, foldButton=nullptr;
void (*goHome)()=nullptr;
Snapshot data{};
float dpi=1, progress=0;
bool expanded=false, moved=false, animating=false, raised=false;
double lastTime=0;
int hover=0, pressed=0;
ULONG_PTR graphicsToken=0;
WNDPROC buttonProc=nullptr;

int px(float n) {return int(std::lround(n*dpi));}
double ms() {
    LARGE_INTEGER freq, value;
    QueryPerformanceFrequency(&freq);
    QueryPerformanceCounter(&value);
    return 1000.0*double(value.QuadPart)/double(freq.QuadPart);
}
Time unixTime() {
    FILETIME file;
    GetSystemTimeAsFileTime(&file);
    return (Time(file.dwHighDateTime)<<32 | file.dwLowDateTime)/10000-11644473600000LL;
}
void localClock(Time t, wchar_t* buffer, size_t size) {
    const Time local=(t/60000+480)%1440;
    swprintf_s(buffer,size,L"%02d:%02d",int(local/60),int(local%60));
}
void remaining(Time delta, wchar_t* buffer, size_t size) {
    const auto secs=std::max<Time>(0,(delta+999)/1000);
    swprintf_s(buffer,size,L"%02lld:%02lld",secs/60,secs%60);
}
bool eventFirst() {return data.count>0 && data.rows[0].start!=0;}
int foldedCount() {return std::min(data.count,2);}
float lineHeight(int i) {
    if(i==0 && eventFirst()) return data.rows[i].place[0]?78.f:60.f;
    return Row;
}
float height(int count) {
    float total=Header+10;
    if(count==0) total+=40;
    for(int i=0;i<count;i++) total+=lineHeight(i);
    return total;
}
float ease(float t) {return t*t*(3.f-2.f*t);}
bool reduced() {
    BOOL enabled=TRUE;
    SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION,0,&enabled,0);
    return data.reduce || !enabled;
}
Color ink(BYTE alpha=255) {
    return data.dark ? Color(alpha,245,247,255):Color(alpha,25,31,57);
}
void label(Graphics& g, const WCHAR* value, float x, float y, float w, float size,
           Color color, bool bold=false, bool end=false, bool digits=false) {
    Font font(digits?L"Segoe UI":L"Microsoft YaHei UI",size,bold?FontStyleBold:FontStyleRegular,UnitPixel);
    StringFormat format;
    format.SetAlignment(end?StringAlignmentFar:StringAlignmentNear);
    format.SetLineAlignment(StringAlignmentCenter);
    format.SetTrimming(StringTrimmingEllipsisCharacter);
    format.SetFormatFlags(StringFormatFlagsNoWrap);
    SolidBrush brush(color);
    g.DrawString(value,-1,&font,RectF(x,y-14,w,28),&format,&brush);
}
void rounded(Graphics& g, Color color, float x,float y,float w,float h,float radius){
    if(w<=0||h<=0)return;
    float d=std::min({radius*2,w,h});
    GraphicsPath path;
    path.AddArc(x,y,d,d,180,90);
    path.AddArc(x+w-d,y,d,d,270,90);
    path.AddArc(x+w-d,y+h-d,d,d,0,90);
    path.AddArc(x,y+h-d,d,d,90,90);
    path.CloseFigure();
    SolidBrush brush(color);
    g.FillPath(&brush,&path);
}

void paint(Graphics& g,float h) {
    const auto now=unixTime();
    const float travel=ease(progress);
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    g.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
    g.ScaleTransform(dpi,dpi);
    const BYTE opacity=(!data.clarity||data.clarity>=100)?255:BYTE(252-data.clarity*0.51f);
    const Color top=data.dark?Color(opacity,32,46,75):Color(opacity,244,247,255);
    const Color bottom=data.dark?Color(opacity,22,31,55):Color(opacity,231,235,250);
    LinearGradientBrush wash(PointF(0,-1),PointF(0,h+2),top,bottom);
    g.FillRectangle(&wash,-1.f,-1.f,Width+2,h+2);
    for(int id:{HOME_ID,FOLD_ID}) {
        if(pressed==id || hover==id)rounded(g,ink(pressed==id?44:22),id==HOME_ID?8.f:274.f,6,38,31,10);
    }
    Pen logo(ink(),2.f);
    logo.SetStartCap(LineCapRound);
    logo.SetEndCap(LineCapRound);
    GraphicsPath mark;
    mark.AddBezier(15.f,26.f,20.f,19.f,29.f,11.f,24.f,23.f);
    mark.AddBezier(24.f,23.f,23.f,27.f,33.f,14.f,33.f,20.f);
    mark.AddBezier(33.f,20.f,33.f,26.f,37.f,23.f,40.f,21.f);
    g.DrawPath(&logo,&mark);
    SYSTEMTIME date;
    GetLocalTime(&date);
    wchar_t text[64]={};
    swprintf_s(text,L"%u月%u日  周%c",unsigned(date.wMonth),unsigned(date.wDay),L"日一二三四五六"[date.wDayOfWeek]);
    label(g,text,50,21,151,14,ink(),true);
    if(data.focus>0) {
        remaining(data.paused?data.focus:data.focus-now,text,64);
        label(g,text,203,21,64,14,ink(),true,true,true);
        if(data.paused)label(g,L"Ⅱ",184,21,20,12,ink(165));
    } else if(data.alerts) {
        swprintf_s(text,L"%d 条提醒",data.alerts);
        label(g,text,197,21,72,12,ink(198),false,true);
    }
    if(data.count>foldedCount()) {
        if(progress<0.98f) {
            swprintf_s(text,L"%d",data.count-foldedCount());
            label(g,text,272,21,15,12,ink(BYTE(170*(1-travel))),false,true,true);
        }
        auto saved=g.Save();
        g.TranslateTransform(299,22);
        g.RotateTransform(180*travel);
        Pen stroke(ink(220),1.7f);
        stroke.SetStartCap(LineCapRound);
        stroke.SetEndCap(LineCapRound);
        stroke.SetLineJoin(LineJoinRound);
        PointF chevron[]={{-5,-2},{0,2.5f},{5,-2}};
        g.DrawLines(&stroke,chevron,3);
        g.Restore(saved);
    }
    rounded(g,data.dark?Color(25,255,255,255):Color(137,255,255,255),10,Header-2,300,h-50,12);
    if(!data.count)label(g,L"今天没有更多安排",23,63,270,14,ink(184));
    float y=Header;
    for(int i=0;i<data.count;i++) {
        const Line& item=data.rows[i];
        float rh=lineHeight(i);
        const bool extra=i>=foldedCount();
        if(y>=h-6)break;
        const float reveal=extra?std::clamp((h-y-6)/rh,0.f,1.f):1.f;
        const BYTE alpha=BYTE(255*reveal);
        const float mid=y+rh/2+(1-reveal)*5;
        if(item.start && !i) {
            bool active=item.start<=now;
            const Color accent=active?Color(255,46,188,144):Color(255,128,144,245);
            rounded(g,accent,21,y+6,4,rh-14,2);
            label(g,item.title,33,y+17,178,16,ink(),true);
            wchar_t from[16],to[16];
            localClock(item.start,from,16);
            localClock(item.end,to,16);
            if(item.end>item.start)swprintf_s(text,L"%s – %s",from,to);
            else wcscpy_s(text,from);
            label(g,text,33,y+38,155,13,ink(204),false,false,true);
            if(item.place[0])label(g,item.place,33,y+57,257,12,ink(180));
            const Time until=(active?item.end:item.start)-now;
            if(active || until<=60000LL*data.minutes) {
                label(g,active?L"剩余":L"距开始",210,y+14,83,11,ink(164),false,true);
                remaining(until,text,64);
                label(g,text,204,y+35,90,18,ink(),true,true,true);
            }
            if(active && item.end>item.start) {
                const float ratio=std::clamp(float(now-item.start)/float(item.end-item.start),0.f,1.f);
                rounded(g,ink(30),33,y+rh-7,259,2.5f,1.25f);
                rounded(g,accent,33,y+rh-7,259*ratio,2.5f,1.25f);
            }
        } else if(item.start) {
            rounded(g,Color(alpha,147,129,238),22,mid-8,4,16,2);
            label(g,item.title,34,mid,190,13,ink(alpha),true);
            localClock(item.start,text,64);
            label(g,text,227,mid,65,13,ink(alpha),false,true,true);
        } else {
            Pen ring(ink(BYTE(163*reveal)),1.25f);
            g.DrawEllipse(&ring,22.f,mid-6.f,12.f,12.f);
            label(g,item.title,43,mid,250,14,ink(alpha));
        }
        y+=rh;
    }
}

RECT workArea() {
    MONITORINFO info{};
    info.cbSize=sizeof(info);
    GetMonitorInfoW(MonitorFromWindow(win,MONITOR_DEFAULTTONEAREST),&info);
    return info.rcWork;
}

bool draw() {
    float logical=height(foldedCount())+(height(data.count)-height(foldedCount()))*ease(progress);
    SIZE size{px(Width),px(logical)};
    RECT rc{};
    GetWindowRect(win,&rc);
    RECT area=workArea();
    POINT dest{moved?rc.left:area.right-size.cx-px(16),moved?rc.top:area.top+px(16)};
    dest.x=std::max(area.left,std::min(dest.x,area.right-size.cx));
    dest.y=std::max(area.top,std::min(dest.y,area.bottom-size.cy));
    BITMAPINFO info{};
    info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biBitCount=32;
    info.bmiHeader.biPlanes=1;
    info.bmiHeader.biWidth=size.cx;
    info.bmiHeader.biHeight=-size.cy;
    void* pixels=nullptr;
    HDC dc=CreateCompatibleDC(nullptr);
    HBITMAP bitmap=CreateDIBSection(dc,&info,DIB_RGB_COLORS,&pixels,nullptr,0);
    if(!dc||!bitmap||!pixels){if(bitmap)DeleteObject(bitmap);if(dc)DeleteDC(dc);return false;}
    HGDIOBJ previous=SelectObject(dc,bitmap);
    {
        Bitmap frame(size.cx,size.cy,size.cx*4,PixelFormat32bppPARGB,static_cast<BYTE*>(pixels));
        Graphics g(&frame);
        g.Clear(Color(0,0,0,0));
        paint(g,logical);
    }
    POINT origin{};
    BLENDFUNCTION blend{AC_SRC_OVER,0,255,AC_SRC_ALPHA};
    BOOL ok=UpdateLayeredWindow(win,nullptr,&dest,&size,dc,&origin,0,&blend,ULW_ALPHA);
    SelectObject(dc,previous);
    DeleteObject(bitmap);
    DeleteDC(dc);
    return ok!=FALSE;
}

// Traverse the same curve in either direction. Reversing never resets height.
void advance() {
    const double now=ms();
    float step=float((now-lastTime)/242.);
    lastTime=now;
    progress=std::clamp(progress+(expanded?step:-step),0.f,1.f);
    if((expanded && progress>=1)||(!expanded && progress<=0)) {
        KillTimer(win,MOTION);
        animating=false;
    }
    draw();
}
void toggle() {
    if(data.count<=foldedCount())return;
    if(animating)advance();
    expanded=!expanded;
    SetWindowTextW(foldButton,expanded?L"收起日程":L"展开日程");
    lastTime=ms();
    animating=!reduced() && SetTimer(win,MOTION,10,nullptr)!=0;
    if(!animating){
        KillTimer(win,MOTION);
        progress=expanded?1.f:0.f;
        draw();
    }
}

// Real button HWNDs expose the same two actions to Windows accessibility.
LRESULT CALLBACK button(HWND b,UINT msg,WPARAM wp,LPARAM lp) {
    int id=GetDlgCtrlID(b);
    switch(msg) {
        // The single premultiplied surface already contains both button faces.
        case WM_PAINT: ValidateRect(b,nullptr); return 0;
        case WM_PRINT: case WM_PRINTCLIENT: case WM_ERASEBKGND: return TRUE;
        case WM_MOUSEMOVE: if(hover!=id) {
            hover=id;
            TRACKMOUSEEVENT e{sizeof(e),TME_LEAVE,b,0};
            TrackMouseEvent(&e);
            draw();
        } break;
        case WM_MOUSELEAVE: if(hover==id){hover=0;draw();}break;
        case WM_LBUTTONDOWN: pressed=id; draw(); break;
        case WM_CAPTURECHANGED: case WM_LBUTTONUP: if(pressed){pressed=0;draw();}break;
        case WM_SETCURSOR: SetCursor(LoadCursorW(nullptr,IDC_HAND));return TRUE;
    }
    return CallWindowProcW(buttonProc,b,msg,wp,lp);
}
LRESULT CALLBACK windowProc(HWND hwnd,UINT msg,WPARAM wp,LPARAM lp) {
    switch(msg) {
        case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
        case WM_ERASEBKGND: case WM_DRAWITEM: return TRUE;
        case WM_COMMAND:
            if(HIWORD(wp)==BN_CLICKED && IsWindowVisible(hwnd)) {
                if(LOWORD(wp)==HOME_ID && HWND(lp)==homeButton)goHome();
                if(LOWORD(wp)==FOLD_ID && HWND(lp)==foldButton)toggle();
            }
            return 0;
        case WM_CLOSE: goHome();return 0;
        case WM_LBUTTONDOWN:
            if(GET_Y_LPARAM(lp)<px(Header)) {
                ReleaseCapture();
                SendMessageW(hwnd,WM_NCLBUTTONDOWN,HTCAPTION,0);
            } else goHome();
            return 0;
        case WM_ENTERSIZEMOVE: moved=true;return 0;
        case WM_EXITSIZEMOVE: if(IsWindowVisible(hwnd))draw();return 0;
        case WM_DPICHANGED: case WM_DISPLAYCHANGE:
            PostMessageW(hwnd,WM_APP+7,0,0);return 0;
        case WM_APP+7:
            if(IsWindowVisible(hwnd)){
                dpi=GetDpiForWindow(hwnd)/96.f;
                MoveWindow(homeButton,px(4),0,px(44),px(42),FALSE);
                MoveWindow(foldButton,px(270),0,px(50),px(42),FALSE);
                draw();
            }
            return 0;
        case WM_TIMER:
            if(!IsWindowVisible(hwnd))return 0;
            if(wp==MOTION && animating)advance();
            else if(wp==CLOCK_TICK && !animating)draw();
            return 0;
    }
    return DefWindowProcW(hwnd,msg,wp,lp);
}
HWND makeButton(int id,const wchar_t* caption,int x,int width) {
    auto b=CreateWindowExW(WS_EX_TRANSPARENT,L"BUTTON",caption,WS_CHILD|WS_VISIBLE|BS_PUSHBUTTON|WS_TABSTOP,
        px(float(x)),0,px(float(width)),px(42),win,HMENU(INT_PTR(id)),GetModuleHandleW(nullptr),nullptr);
    if(!b)return nullptr;
    auto original=reinterpret_cast<WNDPROC>(SetWindowLongPtrW(b,GWLP_WNDPROC,reinterpret_cast<LONG_PTR>(button)));
    if(!original)return nullptr;
    buttonProc=original;
    return b;
}
}

extern "C" HWND mimo_create(void (*action)()) {
    if(win)return win;
    goHome=action;
    GdiplusStartupInput startup;
    if(GdiplusStartup(&graphicsToken,&startup,nullptr)!=Ok)return nullptr;
    WNDCLASSW cls{};
    cls.hInstance=GetModuleHandleW(nullptr);
    cls.lpszClassName=ClassName;
    cls.lpfnWndProc=windowProc;
    cls.hCursor=LoadCursorW(nullptr,IDC_ARROW);
    if(!RegisterClassW(&cls))return nullptr;
    win=CreateWindowExW(WS_EX_LAYERED|WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE,ClassName,L"Mimo · 桌面",
        WS_POPUP,0,0,320,114,nullptr,nullptr,cls.hInstance,nullptr);
    if(!win)return nullptr;
    dpi=GetDpiForWindow(win)/96.f;
    homeButton=makeButton(HOME_ID,L"打开主窗",4,44);
    foldButton=makeButton(FOLD_ID,L"展开日程",270,50);
    if(!homeButton||!foldButton)return nullptr;
    const DWORD round=DWMWCP_ROUND, border=DWMWA_COLOR_NONE;
    DwmSetWindowAttribute(win,DWMWA_WINDOW_CORNER_PREFERENCE,&round,sizeof(round));
    DwmSetWindowAttribute(win,DWMWA_BORDER_COLOR,&border,sizeof(border));
    return win;
}
extern "C" int mimo_present(const Snapshot* view,int top,int first) {
    if(!win || !view || view->count<0 || view->count>10)return 0;
    const bool changed=first || memcmp(&data,view,sizeof(data))!=0;
    data=*view;
    if(first || data.count<=foldedCount()) {
        KillTimer(win,MOTION);
        expanded=animating=false;
        progress=0;
        SetWindowTextW(foldButton,L"展开日程");
    }
    ShowWindow(foldButton,data.count>foldedCount()?SW_SHOWNA:SW_HIDE);
    if(changed && !draw())return 0;
    if(first || raised!=bool(top)) {
        raised=top!=0;
        if(!SetWindowPos(win,raised?HWND_TOPMOST:HWND_BOTTOM,0,0,0,0,
            SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE|SWP_SHOWWINDOW|SWP_NOOWNERZORDER))return 0;
    }
    if((data.focus && !data.paused)||eventFirst())SetTimer(win,CLOCK_TICK,1000,nullptr);
    else KillTimer(win,CLOCK_TICK);
    return 1;
}
extern "C" void mimo_hide() {
    if(!win)return;
    KillTimer(win,MOTION);
    KillTimer(win,CLOCK_TICK);
    ShowWindow(win,SW_HIDE);
    hover=pressed=0;
    animating=false;
    SecureZeroMemory(&data,sizeof(data));
}
