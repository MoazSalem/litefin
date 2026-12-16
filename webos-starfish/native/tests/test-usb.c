#include "usb_browser.h"
#include <stdio.h>
#include <stdlib.h>
int main(int argc,char **argv){if(argc<2)return 2;if(argc==3){char p[2048];if(!usb_resolve(argv[1],atoi(argv[2]),p,sizeof p))return 3;puts(p);return 0;}char *s=usb_browse(argv[1]);if(!s)return 4;puts(s);free(s);return 0;}
