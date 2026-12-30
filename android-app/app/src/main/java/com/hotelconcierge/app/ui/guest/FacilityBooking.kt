package com.hotelconcierge.app.ui.guest

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.hotelconcierge.app.data.Api
import com.hotelconcierge.app.data.Facility
import com.hotelconcierge.app.data.FacilityBooking
import com.hotelconcierge.app.data.FacilityDay
import com.hotelconcierge.app.data.GuestInfo
import com.hotelconcierge.app.data.Live
import com.hotelconcierge.app.data.jsonOf
import com.hotelconcierge.app.ui.FACILITY_KIND
import com.hotelconcierge.app.ui.FACILITY_STATUS
import com.hotelconcierge.app.ui.common.EmptyState
import com.hotelconcierge.app.ui.common.Field
import com.hotelconcierge.app.ui.common.HcCard
import com.hotelconcierge.app.ui.common.InfoText
import com.hotelconcierge.app.ui.common.Loading
import com.hotelconcierge.app.ui.common.PrimaryButton
import com.hotelconcierge.app.ui.common.SectionLabel
import com.hotelconcierge.app.ui.common.StatusPill
import com.hotelconcierge.app.ui.dayChip
import com.hotelconcierge.app.ui.dayLong
import com.hotelconcierge.app.ui.pct
import com.hotelconcierge.app.ui.peopleLabel
import com.hotelconcierge.app.ui.rangeLabel
import com.hotelconcierge.app.ui.rupees
import com.hotelconcierge.app.ui.slotLabel
import com.hotelconcierge.app.ui.staff.rememberToast
import com.hotelconcierge.app.ui.common.QuickTexts
import com.hotelconcierge.app.ui.theme.HC
import com.hotelconcierge.app.ui.time12
import kotlinx.coroutines.launch
import java.time.Instant

/** A slot in the swimming pool, the gym or the spa. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FacilityBookingSection(info: GuestInfo, kind: String) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    val today = info.today
    val (label, icon) = FACILITY_KIND.getValue(kind)
    var list by remember { mutableStateOf<List<Facility>?>(null) }
    var chosen by remember { mutableStateOf<Int?>(null) }
    var date by remember { mutableStateOf(today) }
    var people by remember { mutableIntStateOf(1) }
    var day by remember { mutableStateOf<FacilityDay?>(null) }
    var time by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var mine by remember { mutableStateOf<List<FacilityBooking>>(emptyList()) }
    var confirming by remember { mutableStateOf(false) }
    var cancelling by remember { mutableStateOf<FacilityBooking?>(null) }

    val f = list?.firstOrNull { it.id == chosen } ?: list?.firstOrNull()
    val id = f?.id

    suspend fun loadSlots() { if (id != null) day = runCatching { Api.get<FacilityDay>("/api/guest/facilities/$id/slots?date=$date") }.getOrDefault(FacilityDay()) }
    suspend fun loadMine() { runCatching { Api.get<List<FacilityBooking>>("/api/guest/facilities/bookings") }.onSuccess { all -> mine = all.filter { it.kind == kind } } }
    LaunchedEffect(Unit) {
        list = runCatching { Api.get<List<Facility>>("/api/guest/facilities").filter { it.kind == kind } }.getOrDefault(emptyList())
        loadMine()
    }
    LaunchedEffect(id, date) { day = null; time = null; loadSlots() }
    LaunchedEffect(people) { time = null }
    LaunchedEffect(f) { if (f != null) people = minOf(people, f.capacity) }
    // The listener outlives a change of day, so it must always call the newest loadSlots.
    val refresh by rememberUpdatedState<suspend () -> Unit> { loadSlots(); loadMine() }
    LaunchedEffect(Unit) { Live.events.collect { if (it.name in setOf("facility:updated", "connect")) refresh() } }

    val gst = if (info.taxes.otherPct > 0) " + ${pct(info.taxes.otherPct)}% GST" else ""
    fun book(facility: Facility, at: String) = scope.launch {
        busy = true
        runCatching {
            Api.send("POST", "/api/guest/facilities/bookings", jsonOf("facilityId" to facility.id, "date" to date, "time" to at, "people" to people, "note" to note))
        }
            .onSuccess { toast("${facility.name} booked for ${time12(at)}"); time = null; note = ""; loadMine() }
            .onFailure { toast(it.message ?: "Couldn't book") }
        busy = false
        loadSlots()
    }

    if (list == null) return Loading(Modifier.fillMaxWidth().height(80.dp))
    if (f == null) {
        EmptyState(icon, "$label booking is closed right now. Please message the front desk.", Modifier.fillMaxWidth())
    } else {
        val all = list.orEmpty()
        if (all.size > 1) Label("Choose")
        all.forEach { x ->
            val on = all.size > 1 && x.id == f.id
            HcCard(Modifier.clip(RoundedCornerShape(18.dp)).clickable { chosen = x.id }, border = if (on) HC.Green else HC.Border) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(if (on) HC.Green else HC.GreenSoft), contentAlignment = Alignment.Center) {
                        Icon(icon, null, tint = if (on) Color.White else HC.Green)
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(x.name, fontWeight = FontWeight.SemiBold)
                        Text("${time12(x.open)} – ${time12(x.close)} · ${slotLabel(x.minutes)}", color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                        if (x.note.isNotBlank()) Text(x.note, color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(if (x.pricePaise > 0) rupees(x.pricePaise) else "Free", fontWeight = FontWeight.Bold)
                        if (x.pricePaise > 0) Text("per person", color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }

        Label("Day")
        DayChips(today, date) { date = it }
        Label("Guests")
        Row(Modifier.clip(RoundedCornerShape(12.dp)).background(HC.Green), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Remove, "Fewer people", tint = Color.White, modifier = Modifier.clickable { people = maxOf(1, people - 1) }.padding(12.dp).size(18.dp))
            Icon(Icons.Outlined.Group, null, tint = Color.White, modifier = Modifier.size(18.dp))
            Text("  ${peopleLabel(people)}", color = Color.White, fontWeight = FontWeight.Bold, modifier = Modifier.widthIn(min = 90.dp))
            Icon(Icons.Outlined.Add, "More people", tint = Color.White, modifier = Modifier.clickable { people = minOf(f.capacity, people + 1) }.padding(12.dp).size(18.dp))
        }
        Label("Time")
        val slots = day?.slots
        when {
            slots == null -> Loading(Modifier.fillMaxWidth().height(60.dp))
            slots.none { it.left >= people } -> InfoText("No free time for ${peopleLabel(people)} on this day. Please try another day.")
            else -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                slots.forEach { s ->
                    val on = time == s.time
                    val open = s.left >= people
                    Surface(
                        onClick = { time = s.time }, enabled = open, shape = RoundedCornerShape(12.dp),
                        color = when { on -> HC.Green; open -> HC.Surface; else -> HC.Surface2 },
                        border = BorderStroke(1.dp, if (on) HC.Green else HC.Border),
                    ) {
                        Column(Modifier.width(80.dp).padding(vertical = 7.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(
                                time12(s.time), fontWeight = FontWeight.SemiBold,
                                color = when { on -> Color.White; open -> HC.Text; else -> HC.Muted.copy(alpha = 0.6f) },
                                textDecoration = if (open) null else TextDecoration.LineThrough,
                            )
                            if (open) Text("${s.left} left", style = MaterialTheme.typography.labelSmall, color = if (on) Color.White else HC.Muted)
                        }
                    }
                }
            }
        }
        Text("Greyed-out times are full (or already past).", color = HC.Muted, style = MaterialTheme.typography.bodySmall)

        time?.let { t ->
            val price = f.pricePaise * people
            QuickTexts(kind, note, { note = it }, 300, "Common requests")
            Field(note, { note = it.take(300) }, "Anything we should know? (optional)", singleLine = false)
            PrimaryButton(
                "Book ${dayChip(date, today)} ${time12(t)} · ${if (price > 0) rupees(price) + (if (gst.isNotEmpty()) " + GST" else "") else "Free"}",
                { if (price > 0) confirming = true else book(f, t) }, loading = busy, modifier = Modifier.fillMaxWidth(),
            )
            if (confirming) AlertDialog(
                onDismissRequest = { confirming = false },
                title = { Text("Book ${f.name}?") },
                text = { Text("${peopleLabel(people)}, ${dayLong(date)} ${time12(t)}\n${rupees(price)}$gst, added to your room bill.") },
                confirmButton = { TextButton(onClick = { confirming = false; book(f, t) }) { Text("Book", color = HC.Maroon) } },
                dismissButton = { TextButton(onClick = { confirming = false }) { Text("Not now") } },
                containerColor = HC.Surface,
            )
        }
    }

    val upcoming = mine.filter { (it.status == "confirmed" || it.status == "arrived") && Instant.parse(it.endsAt).isAfter(Instant.now()) }
    if (upcoming.isNotEmpty()) {
        Spacer(Modifier.height(6.dp))
        SectionLabel("Your ${label.lowercase()} bookings")
        upcoming.forEach { b ->
            HcCard {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(icon, null, tint = HC.Green)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(b.name, fontWeight = FontWeight.SemiBold)
                        Text(rangeLabel(b.startLocal, b.endLocal), color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                        Text(
                            listOf(peopleLabel(b.people), if (b.pricePaise > 0) rupees(b.pricePaise) else "", b.note).filter { it.isNotBlank() }.joinToString(" · "),
                            color = HC.Muted, style = MaterialTheme.typography.bodySmall,
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            FACILITY_STATUS[b.status]?.let { (l, tone) -> StatusPill(l, tone) }
                            if (b.status == "confirmed" && Instant.parse(b.startsAt).isAfter(Instant.now())) TextButton(onClick = { cancelling = b }) { Text("Cancel", color = HC.Maroon) }
                        }
                    }
                }
            }
        }
    }

    cancelling?.let { b ->
        AlertDialog(
            onDismissRequest = { cancelling = null },
            title = { Text("Cancel this booking?") },
            text = { Text("${b.name}, ${rangeLabel(b.startLocal, b.endLocal)}.${if (b.pricePaise > 0) " It will be removed from your bill." else ""}") },
            confirmButton = {
                TextButton(onClick = {
                    cancelling = null
                    scope.launch {
                        runCatching { Api.send("POST", "/api/guest/facilities/bookings/${b.id}/cancel") }.onFailure { toast(it.message ?: "Failed") }
                        loadMine(); loadSlots()
                    }
                }) { Text("Cancel booking", color = HC.Maroon) }
            },
            dismissButton = { TextButton(onClick = { cancelling = null }) { Text("Keep it") } },
            containerColor = HC.Surface,
        )
    }
}
