package com.hotelconcierge.app.ui.staff

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.hotelconcierge.app.data.Api
import com.hotelconcierge.app.data.MyDuty
import com.hotelconcierge.app.data.Session
import com.hotelconcierge.app.data.SessionStore
import com.hotelconcierge.app.data.jsonOf
import com.hotelconcierge.app.data.loadDuty
import com.hotelconcierge.app.ui.theme.HC
import kotlinx.coroutines.launch

/**
 * On top of every staff screen: one button to go on or off duty. The login stays saved, so this is all
 * they do at the start and end of a shift. Housekeepers can also take a break (no new jobs).
 */
@Composable
fun DutyBar(session: Session.Staff) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    val duty by SessionStore.duty.collectAsState()
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(session.token) { loadDuty() }

    fun choose(next: String) = scope.launch {
        busy = true
        runCatching { Api.put<MyDuty>("/api/staff/me/duty", jsonOf("duty" to next)) }
            .onSuccess {
                SessionStore.setDuty(it.duty)
                if (it.alone) toast("Nobody else of your team is on duty now.")
            }
            .onFailure { toast(it.message ?: "Couldn't change it. Please try again.") }
        busy = false
    }

    val housekeeper = session.role == "housekeeping"
    val (color, dot, title) = when (duty) {
        "on" -> Triple(HC.GreenSoft, HC.Green, "On duty")
        "break" -> Triple(HC.AmberSoft, HC.Amber, "On a break")
        else -> Triple(HC.Surface2, HC.Muted, "Off duty")
    }
    Row(Modifier.fillMaxWidth().background(color).padding(start = 16.dp, end = 10.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(dot))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Bold)
            Text(
                when (duty) {
                    "on" -> "This phone rings for new work"
                    "break" -> "No new jobs until you are back"
                    else -> "This phone does not ring"
                },
                style = MaterialTheme.typography.bodySmall, color = HC.Muted,
            )
        }
        if (housekeeper && duty == "on") TextButton(onClick = { choose("break") }, enabled = !busy) { Text("Break", color = HC.Maroon) }
        if (housekeeper && duty == "break") TextButton(onClick = { choose("off") }, enabled = !busy) { Text("Off duty", color = HC.Maroon) }
        Button(
            onClick = { choose(if (duty == "on") "off" else "on") }, enabled = !busy, shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = if (duty == "on") HC.Maroon else HC.Green),
        ) { Text(if (duty == "on") "Go off duty" else "Go on duty") }
    }
}
