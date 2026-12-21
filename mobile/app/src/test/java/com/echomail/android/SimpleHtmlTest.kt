package com.echomail.android

import com.echomail.android.screens.isSimpleHtml
import com.echomail.android.screens.withoutBoilerplate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SimpleHtmlTest {
  private fun native(html: String) = isSimpleHtml(withoutBoilerplate(html))

  @Test fun outlookRepliesAreNative() = assertTrue(native("""<html><head><meta charset="utf-8"><title></title><style><!--
    @font-face {font-family:Calibri;} p.MsoNormal {margin:0cm;font-size:11.0pt;} --></style></head><body lang="EN-GB"><div class="WordSection1">
    <p class="MsoNormal" style="background:white"><span style="color:black">Thanks, see you then.</span></p>
    <div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p><b>From:</b> Ann</p></div></div></body></html>"""))

  @Test fun gmailRepliesAreNative() = assertTrue(native("""<div dir="ltr">Sure!</div><br><div class="gmail_quote"><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div style="background-color:rgb(255, 255, 255)">Lunch?</div></blockquote></div>"""))

  @Test fun designedMailKeepsItsPage() {
    for (h in listOf(
      "<table><tr><td>Hi</td></tr></table>",
      "<style>.card{background:#123;color:#fff}</style><div class=\"card\">Hi</div>",
      "<style>table{mso-table-lspace:0pt} .card{background:#123}</style><div class=\"card\">Hi</div>",
      "<div style=\"background:#f4f4f6\">Hi</div>",
      "<div style=\"background-color: whitesmoke;\">Hi</div>",
      "<div style=\"border: 1px solid red\">Hi</div>",
      "<body bgcolor=\"#000000\">Hi</body>",
      "<p>Hi</p><img src=\"cid:logo\">",
    )) assertFalse(h, native(h))
  }

  @Test fun theTitleIsNotPartOfTheMessage() = assertEquals("<html><p>Hi</p></html>", withoutBoilerplate("<html><head><title>Message</title></head><p>Hi</p></html>"))
}
