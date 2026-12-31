package com.hotelconcierge.app.ui.staff

import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.hotelconcierge.app.data.Api
import com.hotelconcierge.app.data.RoomBill
import com.hotelconcierge.app.data.jsonOf
import com.hotelconcierge.app.ui.common.Field
import com.hotelconcierge.app.ui.common.PrimaryButton
import com.hotelconcierge.app.ui.common.SecondaryButton
import com.hotelconcierge.app.ui.theme.HC
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** A phone number the way WhatsApp needs it: digits with the country code. Ten-digit mobile numbers are Indian. "" when it can't be one. */
fun waNumber(value: String): String {
    var digits = value.filter(Char::isDigit)
    if (!value.trim().startsWith("+")) {
        digits = digits.trimStart('0')
        if (digits.length == 10) digits = if (digits[0] in '6'..'9') "91$digits" else ""
    }
    return if (digits.length in 11..15) digits else ""
}

/**
 * Opens the guest's WhatsApp chat with the bill's PDF attached. WhatsApp Business first, as that is usually the hotel's own
 * number; "jid" picks the chat. Without WhatsApp the phone shows every app that can take the file.
 */
private suspend fun sendPdf(context: Context, bill: RoomBill, number: String) {
    val file = withContext(Dispatchers.IO) { File(context.cacheDir, "bills").run { deleteRecursively(); mkdirs(); File(this, bill.pdfName) } }
    Api.download(bill.pdf, file)
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    fun intent() = Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).apply { clipData = ClipData.newRawUri(null, uri) }
    for (app in listOf("com.whatsapp.w4b", "com.whatsapp")) {
        try { return context.startActivity(intent().setPackage(app).putExtra("jid", "$number@s.whatsapp.net")) } catch (_: ActivityNotFoundException) {}
    }
    context.startActivity(Intent.createChooser(intent(), "Send the bill"))
}

/** Saves the bill's PDF in the phone's Downloads, with a notification that opens it. The server draws it now, so it is the newest bill. */
fun downloadPdf(context: Context, server: String, bill: RoomBill) {
    val name = bill.pdfName
    val request = DownloadManager.Request(Uri.parse(server.trimEnd('/') + bill.pdf)).setTitle(name).setMimeType("application/pdf")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
    // Before Android 10 the shared folder needs an extra permission: the notification still opens the file.
    if (Build.VERSION.SDK_INT >= 29) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
    else request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name)
    context.getSystemService(DownloadManager::class.java).enqueue(request)
}

/** The bill on the guest's WhatsApp: a message with the PDF's link, or the PDF file itself. The staff member presses Send. */
@Composable
fun SendBillDialog(bill: RoomBill, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    val saved = bill.stay.guestPhone
    var phone by remember { mutableStateOf(saved) }
    // The number taken at check-in is used as it is. It is only asked for when there is none.
    var asking by remember { mutableStateOf(waNumber(saved).isEmpty()) }
    var busy by remember { mutableStateOf(false) }
    val number = waNumber(phone)
    // A number typed here is kept with the guest, so nobody types it twice.
    suspend fun keepNumber() {
        if (phone.trim() != saved) runCatching { Api.send("PATCH", "/api/staff/stays/${bill.stay.id}", jsonOf("guestPhone" to phone.trim())) }.onFailure { toast("The number was not saved.") }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Send the bill on WhatsApp") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!asking) Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("To ${bill.stay.guestName}, $saved", modifier = Modifier.weight(1f))
                    TextButton(onClick = { asking = true }) { Text("Change") }
                } else Field(phone, { phone = it.filter { c -> c.isDigit() || c in "+ -" }.take(20) }, "Guest's WhatsApp number", placeholder = "e.g. 98765 43210", keyboardType = KeyboardType.Phone)
                Text("WhatsApp opens with the bill ready. You press Send.", color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                PrimaryButton("Send message with link", {
                    val link = Uri.parse("https://wa.me/$number?text=${Uri.encode(bill.whatsappText)}")
                    busy = true
                    scope.launch {
                        keepNumber()
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, link)) }
                            .onSuccess { onDismiss() }.onFailure { toast("WhatsApp could not be opened on this phone.") }
                        busy = false
                    }
                }, enabled = number.isNotEmpty() && !busy)
                if (bill.pdf.isNotEmpty()) {
                    SecondaryButton(if (busy) "Making the PDF..." else "Send the PDF file", {
                        busy = true
                        scope.launch {
                            keepNumber()
                            runCatching { sendPdf(context, bill, number) }
                                .onSuccess { onDismiss() }.onFailure { toast(it.message ?: "The PDF could not be sent.") }
                            busy = false
                        }
                    }, enabled = number.isNotEmpty() && !busy)
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
        containerColor = HC.Surface,
    )
}
