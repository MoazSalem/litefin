/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _XOPEN_SOURCE 700
#include "usb_browser.h"
#include <sys/stat.h>
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include <limits.h>
#include <mntent.h>
#ifndef USB_MOUNTS
#define USB_MOUNTS "/proc/self/mounts"
#endif
#ifndef USB_ROOT
#define USB_ROOT "/tmp/usb"
#endif
#define PATH_LIMIT 1000
#define MAX_ENTRIES 150
static int hexval(char c){if(c>='0'&&c<='9')return c-'0';if(c>='a'&&c<='f')return c-'a'+10;return -1;}
static void encode(const char *s,char *out){const char *hex="0123456789abcdef";while(*s){unsigned char c=(unsigned char)*s++;*out++=hex[c>>4];*out++=hex[c&15];}*out=0;}
static int video(const char *p){const char *e=strrchr(p,'.');return e&&(!strcasecmp(e,".mkv")||!strcasecmp(e,".mp4")||!strcasecmp(e,".m4v"));}
int usb_resolve(const char *token,int directory,char *out,size_t size){
    char rel[PATH_LIMIT+1],path[PATH_LIMIT+sizeof USB_ROOT+2],resolved[PATH_MAX];struct stat st;
    if(!token){errno=EINVAL;return 0;}
    size_t n=strlen(token);if(n%2||n>PATH_LIMIT*2){errno=EINVAL;return 0;}
    for(size_t i=0;i<n;i+=2){int a=hexval(token[i]),b=hexval(token[i+1]);if(a<0||b<0||a*16+b<32||a*16+b==127){errno=EINVAL;return 0;}rel[i/2]=(char)(a*16+b);}rel[n/2]=0;
    if(rel[0]=='/'||strchr(rel,'\\')||strstr(rel,"..")){errno=EINVAL;return 0;}
    snprintf(path,sizeof path,"%s%s%s",USB_ROOT,*rel?"/":"",rel);
    if(!realpath(path,resolved))return 0;
    /* The canonical path must equal the requested path, rejecting symlinks and traversal. */
    if(strcmp(path,resolved)){errno=EACCES;return 0;}
    if(lstat(resolved,&st))return 0;
    if(directory?!S_ISDIR(st.st_mode):(!S_ISREG(st.st_mode)||!video(resolved))){errno=EINVAL;return 0;}
    if(strlen(resolved)>=size){errno=ENAMETOOLONG;return 0;}strcpy(out,resolved);return 1;
}
static void jsonstr(FILE *f,const char *s){fputc('"',f);for(const unsigned char *p=(const unsigned char*)s;*p;p++){if(*p=='"'||*p=='\\')fputc('\\',f);if(*p<32)fprintf(f,"\\u%04x",*p);else fputc(*p,f);}fputc('"',f);}
static int mounts(void){FILE *f=fopen(USB_MOUNTS,"r");if(!f)return -1;char line[4096],dev[512],path[1024];int n=0;while(fgets(line,sizeof line,f))if(sscanf(line,"%511s %1023s",dev,path)==2&&!strncmp(path,USB_ROOT "/",sizeof USB_ROOT))n++;fclose(f);return n;}
/* Bookmark identity only. A missing/stale mount table must not block browsing
   or opening a real readable file. Never use this result for access control. */
static const char *bookmark_relative(const char *path){
    size_t best=sizeof USB_ROOT-1;
    FILE *f=setmntent(USB_MOUNTS,"r");
    if(f){
        struct mntent *e;
        while((e=getmntent(f))){
            const char *dir=e->mnt_dir;size_t n=strlen(dir);
            if(n>best&&!strncmp(dir,USB_ROOT "/",sizeof USB_ROOT)&&
               !strncmp(path,dir,n)&&path[n]=='/')best=n;
        }
        endmntent(f);
    }
    /* webOS normally has /tmp/usb/sdX/sdXn/<file>. When no matching
       mount metadata is available, keep the full root-relative path:
       precise within this volume, without guessing the identity of a different disk. */
    return path+best+1;
}
char *usb_browse(const char *token){
    char *out=NULL;size_t length=0;FILE *f=open_memstream(&out,&length);if(!f)return NULL;
    char path[PATH_MAX];int m=mounts();
    if(!usb_resolve(token,1,path,sizeof path)){int e=errno;fprintf(f,"{\"returnValue\":false,\"code\":\"usb_directory\",\"errno\":%d,\"mountCount\":%d}",e,m);fclose(f);return out;}
    DIR *d=opendir(path);if(!d){int e=errno;fprintf(f,"{\"returnValue\":false,\"code\":\"usb_opendir\",\"errno\":%d,\"mountCount\":%d}",e,m);fclose(f);return out;}
    fprintf(f,"{\"returnValue\":true,\"mountCount\":%d,\"entries\":[",m);
    int count=0,truncated=0;struct dirent *e;
    while((e=readdir(d))){if(e->d_name[0]=='.'||!strcmp(e->d_name,"$RECYCLE.BIN")||!strcmp(e->d_name,"System Volume Information"))continue;
        char full[PATH_MAX],rel[PATH_LIMIT+1],hex[PATH_LIMIT*2+1],canonical[PATH_MAX];struct stat st;
        int n=snprintf(full,sizeof full,"%s/%s",path,e->d_name);if(n<0||n>=(int)sizeof full||lstat(full,&st)||(!S_ISDIR(st.st_mode)&&(!S_ISREG(st.st_mode)||!video(full))))continue;
        const char *r=full+sizeof USB_ROOT;if(strlen(r)>PATH_LIMIT)continue;strcpy(rel,r);encode(rel,hex);
        if(!usb_resolve(hex,S_ISDIR(st.st_mode),canonical,sizeof canonical))continue;
        if(count>=MAX_ENTRIES){truncated=1;break;}
        if(count++)fputc(',',f);
        fputs("{\"name\":",f);jsonstr(f,e->d_name);fprintf(f,",\"token\":\"%s\",\"directory\":%s,\"bytes\":%lld",hex,S_ISDIR(st.st_mode)?"true":"false",(long long)st.st_size);
        if(S_ISREG(st.st_mode)){
            const char *relative=bookmark_relative(canonical);
            encode(relative,hex);
            fprintf(f,",\"relativeToken\":\"%s\",\"mtime\":%lld",hex,(long long)st.st_mtime);
        }
        fputc('}',f);
    }
    closedir(d);fprintf(f,"],\"count\":%d,\"truncated\":%s}",count,truncated?"true":"false");fclose(f);return out;
}
