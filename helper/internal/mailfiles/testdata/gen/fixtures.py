#!/usr/bin/env python3
"""Writes the .eml/.mbox test corpus into testdata/corpus (deterministic). Run from the mailfiles dir."""
import base64, gzip, os, random

OUT = "testdata/corpus"
os.makedirs(OUT, exist_ok=True)

def w(name, data: bytes):
    with open(os.path.join(OUT, name), "wb") as f:
        f.write(data)

def crlf(s: str) -> str:
    return s.replace("\n", "\r\n")

def b64wrap(b: bytes) -> str:
    s = base64.b64encode(b).decode()
    return "\n".join(s[i:i+76] for i in range(0, len(s), 76))

# 1. multipart/alternative, quoted-printable, labels (mirrors the vitest case)
alt = """X-Gmail-Labels: Inbox,Unread,Clients,"Q4, plans"
From: =?UTF-8?Q?Mar=C3=ADa?= <maria@northwind.test>
To: me@example.test, "Ops" <ops@example.test>
Subject: Launch
Date: Tue, 03 Nov 2026 10:00:00 +0000
Message-ID: <abc@northwind.test>
In-Reply-To: <root@example.test>
References: <root@example.test>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="X"

--X
Content-Type: multipart/alternative; boundary="Y"

--Y
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

Caf=C3=A9 at 10 =
sharp.
--Y
Content-Type: text/html; charset=utf-8

<p>Café at 10</p>
--Y--
--X
Content-Type: application/pdf; name="plan.pdf"
Content-Disposition: attachment; filename="plan.pdf"
Content-Transfer-Encoding: base64

JVBERi0x
--X--
"""
w("alt-crlf.eml", crlf(alt).encode("utf-8"))
w("alt-lf.eml", alt.encode("utf-8"))

# 2. mixed with attachments, RFC 2231 names, odd base64
pdf = bytes(range(256)) * 3
mixed = f"""From: "Last, First" <First.Last@Example.TEST>
To: a@x.test; b@x.test, A@X.test, "Q \\"x\\" y" <q@x.test>, mailto:m@x.test, bad, <c@x.test>
Cc: Undisclosed recipients:;
Reply-To: =?utf-8?B?w5xiZXI=?= <uber@x.test>
Subject: =?UTF-8?B?SGVsbG8gd8O2cmxk?= =?utf-8?Q?_again?=   and  more
Date: Wed, 4 Nov 2026 09:15:30 -0500 (EST)
Message-ID: <m2@x.test> <m3@x.test>
References: <r1@x.test>
 <r2@x.test> <r1@x.test>
References: <r3@x.test>
List-Unsubscribe: <mailto:unsub@x.test>
List-Id: News <news.x.test>
Content-Type: multipart/mixed; boundary="==b.o+u(n)d*ary?=="

preamble text
--==b.o+u(n)d*ary?==
Content-Type: text/plain; charset="iso-8859-1"
Content-Transfer-Encoding: quoted-printable

Gr=FC=DFe aus K=F6ln=0D=0Azweite Zeile
--==b.o+u(n)d*ary?==   
Content-Type: application/pdf; name="=?utf-8?Q?r=C3=A9sum=C3=A9?=.pdf"
Content-Disposition: attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf
Content-Transfer-Encoding: base64

{b64wrap(pdf)}
--==b.o+u(n)d*ary?==
Content-Type: text/plain; name="notes.txt"
Content-Disposition: attachment; filename*0="long"; filename*1="name.txt"

plain attachment body
--==b.o+u(n)d*ary?==
Content-Type: application/octet-stream
Content-Disposition: attachment; filename*0*=iso-8859-1''caf%E9; filename*1="_menu.bin"
Content-Transfer-Encoding: BASE64 

AAEC  AwQF
Bg==ab==
--==b.o+u(n)d*ary?==
Content-Type: image/png; name=dir/evil\\name.png
Content-Transfer-Encoding: base64

iVBORw0KGgo=
--==b.o+u(n)d*ary?==
Content-Type: text/plain
Content-Disposition: inline

second text part
--==b.o+u(n)d*ary?==
Content-Type: text/html

<p>extra html, dropped</p>
--==b.o+u(n)d*ary?==--
epilogue that is walked too
"""
w("mixed.eml", crlf(mixed).encode("latin-1"))

# 3. inline cid images, related
png = bytes([0x89, 0x50, 0x4E, 0x47]) + bytes(range(60))
rel = f"""From: Shop <shop@x.test>
To: me@x.test
Subject: Inline
Date: 2026-11-05T08:00:00Z
Message-ID: <rel@x.test>
Content-Type: multipart/related; boundary=REL

--REL
Content-Type: text/html; charset=windows-1252
Content-Transfer-Encoding: quoted-printable

<p>Price: =80 5 =93quoted=94</p><img src=3D"cid:logo@x">
--REL
Content-Type: image/png
Content-ID: <logo@x>
Content-Disposition: inline
Content-Transfer-Encoding: base64

{b64wrap(png)}
--REL
Content-Type: image/gif
Content-ID: <nodisp@x>
Content-Transfer-Encoding: base64

R0lGODlh
--REL
Content-Type: image/jpeg; name="photo.jpg"
Content-ID: <photo@x>
Content-Disposition: inline; filename="photo.jpg"
Content-Transfer-Encoding: base64

/9j/4AAQ
--REL--
"""
w("related.eml", rel.encode())

# 4. charsets
def charset_msg(cs, text, enc="8bit", subj_cs=None):
    raw = text.encode(cs) if cs not in ("utf-16le",) else text.encode("utf-16-le")
    if enc == "base64":
        body = b64wrap(raw).encode()
    elif enc == "quoted-printable":
        body = "".join(chr(c) if 32 < c < 127 and c != 61 else "=%02X" % c for c in raw).encode()
    else:
        body = raw
    subj = text[:12]
    sw = "=?%s?B?%s?=" % (subj_cs or cs, base64.b64encode(subj.encode(subj_cs or cs)).decode())
    head = f"From: t@x.test\r\nSubject: {sw}\r\nDate: Thu, 5 Nov 2026 12:00:00 GMT\r\nContent-Type: text/plain; charset={cs}\r\nContent-Transfer-Encoding: {enc}\r\n\r\n".encode()
    return head + body

w("cs-latin1-qp.eml", charset_msg("iso-8859-1", "Ça coûte 5 € ? Non: 5 ¤ — déjà vu", "quoted-printable") if False else charset_msg("iso-8859-1", "Ça coûte cinq ¤, déjà vu", "quoted-printable"))
w("cs-cp1252.eml", charset_msg("windows-1252", "“Smart” quotes – and € signs…", "8bit"))
w("cs-koi8r.eml", charset_msg("koi8-r", "Привет, мир! Как дела?", "base64"))
w("cs-sjis.eml", charset_msg("shift_jis", "こんにちは世界、テストです。ｶﾀｶﾅ", "base64"))
w("cs-eucjp.eml", charset_msg("euc-jp", "日本語のメールです。", "8bit"))
w("cs-gb2312.eml", charset_msg("gb2312", "你好，世界。这是一封测试邮件。", "base64"))
w("cs-gb18030.eml", charset_msg("gb18030", "你好€ 𠀀 测试", "base64"))
w("cs-big5.eml", charset_msg("big5", "你好，世界。這是測試。", "base64"))
w("cs-euckr.eml", charset_msg("euc-kr", "안녕하세요 세계", "quoted-printable"))
w("cs-utf16.eml", charset_msg("utf-16le", "﻿UTF-16 text ✓", "base64", subj_cs="utf-8"))
jis = "こんにちは、世界".encode("iso-2022-jp")
w("cs-iso2022jp.eml", b"From: =?ISO-2022-JP?B?" + base64.b64encode("山田太郎".encode("iso-2022-jp")) + b"?= <yamada@x.test>\r\nSubject: =?iso-2022-jp?B?" + base64.b64encode("件名テスト".encode("iso-2022-jp")) + b"?=\r\nContent-Type: text/plain; charset=ISO-2022-JP\r\nContent-Transfer-Encoding: 7bit\r\n\r\n" + jis + b"\r\nline2 " + "テスト".encode("iso-2022-jp") + b"\r\n")
w("cs-unknown.eml", b"Subject: =?x-unknown?Q?caf=C3=A9?= =?replacement?Q?a?= =?us-ascii?Q?caf=E9?= =?\"latin1\"?Q?caf=E9?= =?ISO-8859-1*fr?Q?caf=E9?=\r\nContent-Type: text/plain; charset=\"bogus\"\r\n\r\ncaf\xc3\xa9 \xff\xfe bytes\r\n")
w("cs-raw-headers.eml", "From: José Ñúñez <jose@x.test>\r\nTo: Zoë <zoe@x.test>\r\nSubject:  raw   UTF-8 ✓ subject\t with\ttabs \r\n\r\nbody\r\n".encode("utf-8") + b"X-Latin1: caf\xe9\r\n")
w("cs-latin1-raw-header.eml", b"From: Andr\xe9 <andre@x.test>\r\nSubject: caf\xe9 \xa0nbsp\xa0\r\nX-Gmail-Labels: \"Imported\",Caf\xc3\xa9,caf\xc3\xa9,Category Updates,Starred\r\nContent-Type: Text/Plain; Charset=UTF-8\r\n\r\nraw \xc3\xa9 and bad \xe9 \xf0\x9f\x98\x80 \xed\xa0\x80 end\r\n")

# 5. nested message/rfc822
inner = "From: inner@x.test\r\nSubject: =?utf-8?B?SW5uZXIg4pyT?=\r\nContent-Type: text/plain\r\n\r\nInner body\r\n"
fwd = f"""From: outer@x.test
Subject: Fwd: things
Content-Type: multipart/mixed; boundary=OUT

--OUT
Content-Type: text/plain

See below.
--OUT
Content-Type: message/rfc822

{inner}
--OUT
Content-Type: message/rfc822
Content-Transfer-Encoding: base64

{b64wrap(inner.encode())}
--OUT
Content-Type: message/rfc822
Content-Disposition: attachment; filename="saved.eml"

{inner}
--OUT
Content-Type: message/rfc822

no headers here at all
--OUT--
"""
w("nested-rfc822.eml", crlf(fwd).encode())

# 6. missing / odd headers
w("empty.eml", b"")
w("headers-only.eml", b"Subject: only headers\r\nFrom: x@x.test")
w("body-only.eml", b"\r\n\r\njust a body\r\nwith lines\r\n")
w("no-blank-line.eml", b"no colon line\nanother line\n")
w("continuation-first.eml", b"  leading: continuation\r\nSubject: s\r\n\tfolded\r\n  more\r\n:nocolon\r\nX: \r\n\r\nbody")
w("no-ct.eml", b"From: a@b.test\nSubject: plain\nContent-Transfer-Encoding: quoted-printable\n\nsoft=\nbreak =3D ok =ZZ bad =\r\nend\n")
w("ct-empty.eml", b"Content-Type:\r\nContent-Disposition: inline; filename=\"x.txt\"\r\n\r\nempty content type\r\n")
w("multipart-noboundary.eml", b"Content-Type: multipart/mixed\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nhi\r\n--x--\r\n")
w("multipart-unclosed.eml", b"Content-Type: multipart/alternative; boundary=\"u\"\r\n\r\n--u\r\nContent-Type: text/plain\r\n\r\nfirst\r\n--u \t\r\nContent-Type: text/html\r\n\r\n<b>second</b>\r\n--unot a boundary\r\n--u")
w("b64-broken.eml", b"Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\nSGVs=bG8=\r\n")
w("b64-odd.eml", b"Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\nSGVsbG8gd29ybGQ\r\nh\r\n")
w("b64-padbits.eml", b"Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\nSGVsbG9=\r\n")
w("cr-only.eml", b"Subject: cr\rFrom: x@y.test\r\n\r\nline1\rline2\r\n")

# 7. dates
dates = ["Tue, 03 Nov 2026 10:00:00 +0000", "Tue, 3 Nov 2026 10:00:00 -0800 (PST)", "3 Nov 2026 10:00 EST", "Tue, 03 Nov 26 10:00:00 GMT",
         "Tue, 03 Nov 2026 10:00:00", "Sun, 08 Mar 2026 02:30:00", "Sun, 01 Nov 2026 01:30:00", "2026-11-03", "2026-11-03T10:00:00",
         "2026-11-03T10:00:00.123456+05:30", "2026-11-03T24:00:00Z", "11/03/2026 10:00 PM", "Nov 3, 2026", "garbage", "Tue, 31 Feb 2026 10:00:00 +0000",
         "Mon, 1 Jan 1900 00:00:00 +0000", "Fri, 13 Feb 2009 23:31:30 UT", "13 Feb 2009 23:31:30 Z", "Wed, 04 Nov 2026 9:05:03 +0530 (IST) ", "  Wed,\t04 Nov 2026 09:05 GMT+2",
         "Wed, 04 Nov 2026 09:05:00 +05", "+002026-11-04T00:00:00Z", "-000001-01-01T00:00:00Z", "Thu, 01 Jan 1970 00:00:00 GMT-0000", "12:00 2026 Nov 4", "4 November 2026 12:00 am",
         "Wed Nov 04 2026 10:00:00 GMT+0100 (Central European Standard Time)", "2026/11/04 10:00:00 +0100", "Sat, 31 Dec 275760 00:00:00 GMT", "Sat, 31 Dec 275761 00:00:00 GMT",
         "Wed, 04 Nov 2026 10:00:00 +0000 (a) (b)", "Wed, 04 Nov 2026 10:00:00 +0000 (unclosed", "Wed, 04 Nov 2026 10:00:00 +1300", "Wed, 04 Nov 2026 25:00:00 +0000", "1 2 3 4"]
for i, d in enumerate(dates):
    w("date-%02d.eml" % i, ("Date: %s\r\nSubject: date %d\r\n\r\nx\r\n" % (d, i)).encode())

# 8. mbox: mboxrd quoting, preamble, mixed line ends, no trailing newline
mbox = (b"garbage before the first From line\n"
        b"From a@x.test Thu Jan  1 00:00:00 2026\n"
        b"Subject: one\n\n>From quoted\n>>From double\nFrom unquoted splits here\nbody\n\n"
        b"From b@x.test Fri Jan  2 00:00:00 2026\r\n"
        b"Subject: two\r\nDate: Fri, 2 Jan 2026 00:00:00 +0000\r\n\r\nCRLF body\r\n>From quoted crlf\r\n\r\n"
        b"From c@x.test Sat Jan  3 00:00:00 2026\n"
        b"Subject: three\n\nbare cr line\r>From after cr\n\n"
        b"From d@x.test Sun Jan  4 00:00:00 2026\n"
        b"Subject: last, no newline at end\n\nend")
w("basic.mbox", mbox)
w("noeol.mbox", b"From a@x.test Thu Jan  1 00:00:00 2026\nSubject: one\n\nbody\n\nFrom b@x.test no newline")
w("empty.mbox", b"")
w("nofrom.mbox", b"Subject: not an mbox\n\nbody\n")
many = b"".join(b"From s%d@x.test Thu Jan  1 00:00:00 2026\nSubject: msg %d\nMessage-ID: <m%d@x.test>\n\nbody %d\n\n" % (i, i, i, i) for i in range(450))
w("many.mbox", many)

# 9. big mbox (gzip): crosses the 8 MB window, the doubling, the 12 MB batch budget
rnd = random.Random(7)
def att_msg(i, size):
    data = bytes(rnd.getrandbits(8) for _ in range(912)) * (size // 912)
    return (b"From big%d@x.test Thu Jan  1 00:00:00 2026\n" % i +
            b"Subject: big %d\nMessage-ID: <big%d@x.test>\nContent-Type: multipart/mixed; boundary=B\n\n--B\nContent-Type: text/plain\n\nsee attached\n--B\n" % (i, i) +
            b"Content-Type: application/octet-stream; name=\"blob%d.bin\"\nContent-Transfer-Encoding: base64\n\n" % i + b64wrap(data).encode() + b"\n--B--\n\n")
big = b"".join([many[:2000], att_msg(1, 3 << 20), att_msg(2, 7 << 20), many[2000:6000], att_msg(3, 13 << 20), att_msg(4, 1 << 20), many[6000:9000]])
# keep only whole messages from the 'many' slices: cut at From boundaries
with gzip.open(os.path.join(OUT, "big.mbox.gz"), "wb", compresslevel=9) as f:
    f.write(big)
print("ok")
