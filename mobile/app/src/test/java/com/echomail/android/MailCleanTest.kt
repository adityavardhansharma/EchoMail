package com.echomail.android

import com.echomail.android.screens.MailClean
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MailCleanTest {
  @Test fun outlookOnlyBlocksGoAndEveryoneElsesStay() {
    assertEquals("<p>a</p><p>c</p>", MailClean.clean("<p>a</p><!--[if mso]><table><tr><td>b</td></tr></table><![endif]--><p>c</p>"))
    assertEquals("<b>shown</b>", MailClean.clean("<!--[if !mso]><!--><b>shown</b><!--<![endif]-->"))
    assertEquals("<b>shown</b>", MailClean.clean("<![if !mso]><b>shown</b><![endif]>"))
  }

  @Test fun cssInsideCommentsIsKept() {
    val css = "<style type=\"text/css\"><!-- .a{color:red} --></style>"
    assertEquals(css + "x", MailClean.clean("$css<!-- note -->x"))
  }

  @Test fun scriptsGo() = assertEquals("ab", MailClean.clean("a<script type=\"x\">alert('<p>')</script >b"))

  @Test fun trackersGoAndRealImagesStay() {
    for (t in listOf(
      "<img src=\"https://x.com/a.gif\" width=\"1\" height=\"1\">",
      "<img width=1 height=1 src=https://x.com/a.gif>",
      "<img src=\"https://x.com/a.gif\" style=\"display:none\">",
      "<img src=\"https://u1.ct.sendgrid.net/wf/open?upn=abc\" alt=\"\">",
      "<img src=\"https://shop.us1.list-manage.com/track/open.php?u=1\">",
    )) assertTrue(t, MailClean.isTracker(t))
    for (ok in listOf(
      "<img src=\"https://cdn.x.com/hero.jpg\" width=\"600\" height=\"200\">",
      "<img src=\"https://cdn.x.com/hero.jpg\" width=\"100%\" style=\"width:100%;max-width:600px\">",
      "<img src=\"https://cdn.x.com/hero.jpg\" border=\"0\" width=\"20\" style=\"display:block;height:20px\">",
      "<img src=\"https://cdn.sendgrid.net/logo.png\">",
      "<img src=\"cid:logo\" width=\"1\">",
    )) assertFalse(ok, MailClean.isTracker(ok))
    assertEquals("<p>Hi</p>", MailClean.clean("<p>Hi</p><img src=\"https://x.com/o.gif\" width=\"1\">"))
  }
}
