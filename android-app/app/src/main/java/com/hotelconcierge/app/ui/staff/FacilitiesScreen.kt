package com.hotelconcierge.app.ui.staff

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Pool
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.hotelconcierge.app.data.Api
import com.hotelconcierge.app.data.Facility
import com.hotelconcierge.app.data.FacilityBooking
import com.hotelconcierge.app.data.jsonOf
import com.hotelconcierge.app.ui.FACILITY_KIND
import com.hotelconcierge.app.ui.FACILITY_STATUS
import com.hotelconcierge.app.ui.common.EmptyState
import com.hotelconcierge.app.ui.common.ErrorText
import com.hotelconcierge.app.ui.common.Field
import com.hotelconcierge.app.ui.common.HcCard
import com.hotelconcierge.app.ui.common.HcChip
import com.hotelconcierge.app.ui.common.Loading
import com.hotelconcierge.app.ui.common.PrimaryButton
import com.hotelconcierge.app.ui.common.SecondaryButton
import com.hotelconcierge.app.ui.common.SectionLabel
import com.hotelconcierge.app.ui.common.SmallButton
import com.hotelconcierge.app.ui.common.StatusPill
import com.hotelconcierge.app.ui.dayLong
import com.hotelconcierge.app.ui.peopleLabel
import com.hotelconcierge.app.ui.rangeLabel
import com.hotelconcierge.app.ui.rupees
import com.hotelconcierge.app.ui.slotLabel
import com.hotelconcierge.app.ui.theme.HC
import com.hotelconcierge.app.ui.time12
import kotlinx.coroutines.launch
import java.time.LocalDate

// Buttons for each booking status.
private val ACTIONS = mapOf(
    "confirmed" to listOf("arrived" to "Arrived", "no_show" to "No-show", "cancelled" to "Cancel"),
    "arrived" to listOf("completed" to "Done"),
    "no_show" to listOf("confirmed" to "Restore", "cancelled" to "Cancel"),
)
private val HHMM = Regex("([01]\\d|2[0-3]):[0-5]\\d")

/** Pool, gym and spa bookings for a day, and the list guests can book from (front desk). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FacilitiesScreen(onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    val today = remember { LocalDate.now().toString() }
    var date by remember { mutableStateOf(today) }
    var bookings by remember { mutableStateOf<List<FacilityBooking>?>(null) }
    var facilities by remember { mutableStateOf<List<Facility>?>(null) }
    var editing by remember { mutableStateOf<Facility?>(null) }
    var adding by remember { mutableStateOf(false) }
    var cancelling by remember { mutableStateOf<FacilityBooking?>(null) }
    var removing by remember { mutableStateOf<Facility?>(null) }

    suspend fun load() { bookings = runCatching { Api.get<List<FacilityBooking>>("/api/staff/facilities/bookings?date=$date") }.getOrDefault(emptyList()) }
    suspend fun loadFacilities() { facilities = runCatching { Api.get<List<Facility>>("/api/staff/facilities") }.getOrDefault(emptyList()) }
    LaunchedEffect(date) { bookings = null; load() }
    LaunchedEffect(Unit) { loadFacilities() }
    OnLive("facility:booked", "facility:updated") { load() }

    fun setStatus(b: FacilityBooking, status: String) = scope.launch {
        runCatching { Api.send("PATCH", "/api/staff/facilities/bookings/${b.id}", jsonOf("status" to status)) }.onFailure { toast(it.message ?: "Failed") }
        load()
    }
    fun save(f: Facility, id: Int?, onDone: () -> Unit = {}, onError: (String) -> Unit = { toast(it) }) = scope.launch {
        val body = jsonOf(
            "kind" to f.kind, "name" to f.name, "note" to f.note, "open" to f.open, "close" to f.close,
            "minutes" to f.minutes, "capacity" to f.capacity, "pricePaise" to f.pricePaise, "active" to f.active,
        )
        runCatching { if (id == null) Api.send("POST", "/api/staff/facilities", body) else Api.send("PUT", "/api/staff/facilities/$id", body) }
            .onSuccess { onDone(); loadFacilities() }
            .onFailure { onError(it.message ?: "Failed") }
    }

    Column(Modifier.fillMaxSize()) {
        val active = bookings.orEmpty().filter { it.status != "cancelled" }
        val guests = active.filter { it.status != "no_show" }.sumOf { it.people }
        StaffHeader("Pool, gym & spa", "${dayLong(date)} · ${active.size} booking${if (active.size == 1) "" else "s"} · $guests guests", onBack = onBack) {
            SecondaryButton("Add", { adding = true }, icon = Icons.Outlined.Add)
        }
        DayNav(date, today) { date = it }
        LazyColumn(contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val list = bookings
            when {
                list == null -> item { Loading(Modifier.fillMaxWidth().padding(24.dp)) }
                list.isEmpty() -> item { EmptyState(Icons.Outlined.Pool, "No pool, gym or spa bookings on this day.", Modifier.fillMaxWidth()) }
                else -> items(list, key = { it.id }) { b ->
                    HcCard(Modifier.alpha(if (b.status == "confirmed" || b.status == "arrived") 1f else 0.55f)) {
                        Column(Modifier.padding(14.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(time12(b.startLocal.substring(11)), style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                                FACILITY_STATUS[b.status]?.let { (l, tone) -> StatusPill(l, tone) }
                            }
                            Text("${b.name} · ${peopleLabel(b.people)}", fontWeight = FontWeight.SemiBold)
                            Text(
                                "${rangeLabel(b.startLocal, b.endLocal, date)} · Room ${b.roomNumber} · ${b.guestName}${if (b.pricePaise > 0) " · ${rupees(b.pricePaise)}" else ""}",
                                color = HC.Muted, style = MaterialTheme.typography.bodySmall,
                            )
                            if (b.note.isNotBlank()) Text("“${b.note}”", style = MaterialTheme.typography.bodySmall)
                            ACTIONS[b.status]?.let { actions ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                                    actions.forEach { (status, label) ->
                                        SmallButton(label, { if (status == "cancelled") cancelling = b else setStatus(b, status) }, primary = status == "arrived" || status == "completed")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            item { SectionLabel("What guests can book", Modifier.padding(top = 16.dp)) }
            item { Text("A price is added to the room bill. A no-show keeps the charge; Cancel removes it.", color = HC.Muted, style = MaterialTheme.typography.bodySmall) }
            val all = facilities
            when {
                all == null -> item { Loading(Modifier.fillMaxWidth().padding(24.dp)) }
                all.isEmpty() -> item {
                    HcCard {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("Nothing yet. Add your pool, gym or spa, or start with one example of each. The examples stay off until you check the times and prices and switch them on.", color = HC.Muted)
                            SecondaryButton("Add examples", {
                                scope.launch {
                                    runCatching { Api.send("POST", "/api/staff/facilities/sample") }.onFailure { toast(it.message ?: "Failed") }
                                    loadFacilities()
                                }
                            })
                        }
                    }
                }
                else -> items(all, key = { "f${it.id}" }) { f ->
                    HcCard(Modifier.alpha(if (f.active) 1f else 0.6f)) {
                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(FACILITY_KIND.getValue(f.kind).second, null, tint = HC.Green)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(f.name, fontWeight = FontWeight.SemiBold)
                                Text("${time12(f.open)} – ${time12(f.close)} · ${slotLabel(f.minutes)}", color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                                Text("Up to ${f.capacity} at a time · ${if (f.pricePaise > 0) "${rupees(f.pricePaise)} per person" else "Free"}", color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                            }
                            Switch(f.active, { on -> save(f.copy(active = on), f.id) }, colors = SwitchDefaults.colors(checkedTrackColor = HC.Green))
                            IconButton(onClick = { editing = f }) { Icon(Icons.Outlined.Edit, "Edit ${f.name}", tint = HC.Muted) }
                            IconButton(onClick = { removing = f }) { Icon(Icons.Outlined.Delete, "Remove ${f.name}", tint = HC.Muted) }
                        }
                    }
                }
            }
        }
    }

    if (adding || editing != null) {
        ModalBottomSheet(
            onDismissRequest = { adding = false; editing = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = HC.Surface,
        ) {
            FacilityForm(editing) { f, onError -> save(f, editing?.id, onDone = { adding = false; editing = null; toast("Saved") }, onError = onError) }
        }
    }
    cancelling?.let { b ->
        ConfirmDialog(
            "Cancel this booking?", "${b.name} for Room ${b.roomNumber} at ${time12(b.startLocal.substring(11))}. The guest will be told${if (b.pricePaise > 0) " and it will be removed from their bill" else ""}.",
            "Cancel booking", { setStatus(b, "cancelled") }, { cancelling = null },
        )
    }
    removing?.let { f ->
        ConfirmDialog("Remove ${f.name}?", "It disappears from the list. Old bookings and bills keep its details.", "Remove", {
            scope.launch {
                runCatching { Api.send("DELETE", "/api/staff/facilities/${f.id}") }.onFailure { toast(it.message ?: "Failed") }
                loadFacilities()
            }
        }, { removing = null })
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FacilityForm(facility: Facility?, onSave: (Facility, (String) -> Unit) -> Unit) {
    var kind by remember { mutableStateOf(facility?.kind ?: "pool") }
    var name by remember { mutableStateOf(facility?.name ?: "") }
    var open by remember { mutableStateOf(facility?.open ?: "07:00") }
    var close by remember { mutableStateOf(facility?.close ?: "19:00") }
    var minutes by remember { mutableIntStateOf(facility?.minutes ?: 60) }
    var capacity by remember { mutableStateOf((facility?.capacity ?: 10).toString()) }
    var price by remember { mutableStateOf(facility?.pricePaise?.takeIf { it > 0 }?.let { (it / 100.0).let { p -> if (p % 1.0 == 0.0) p.toInt().toString() else p.toString() } } ?: "") }
    var note by remember { mutableStateOf(facility?.note ?: "") }
    var active by remember { mutableStateOf(facility?.active ?: true) }
    var error by remember { mutableStateOf<String?>(null) }
    val pricePaise = price.ifBlank { "0" }.toDoubleOrNull()?.let { Math.round(it * 100).toInt() }
    fun timeInput(v: String) = v.filter { it.isDigit() || it == ':' }.take(5)

    Column(Modifier.padding(horizontal = 20.dp).padding(bottom = 28.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(if (facility == null) "Add a pool, gym or spa" else "Edit ${facility.name}", style = MaterialTheme.typography.titleLarge)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FACILITY_KIND.forEach { (k, v) -> HcChip(v.first, kind == k, { kind = k }) }
        }
        Field(name, { name = it.take(60) }, "Name guests see", placeholder = "e.g. Rooftop pool, Head massage")
        Field(open, { open = timeInput(it) }, "Opens (24-hour, e.g. 07:00)")
        Field(close, { close = timeInput(it) }, "Closes (24-hour, e.g. 19:00)")
        Text("One slot lasts", style = MaterialTheme.typography.labelLarge)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            (listOf(30, 45, 60, 90, 120, 180) + minutes).distinct().sorted().forEach { m -> HcChip("$m min", minutes == m, { minutes = m }) }
        }
        Field(capacity, { capacity = it.filter(Char::isDigit).take(3) }, "Guests at the same time", keyboardType = KeyboardType.Number)
        Field(price, { price = it.filter { c -> c.isDigit() || c == '.' }.take(8) }, "Price per person (₹, before GST)", keyboardType = KeyboardType.Decimal, supporting = "Leave empty if it is free.")
        Field(note, { note = it.take(200) }, "Note for guests (optional)", placeholder = "e.g. Towels at the pool")
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Guests can book it", Modifier.weight(1f))
            Switch(active, { active = it }, colors = SwitchDefaults.colors(checkedTrackColor = HC.Green))
        }
        ErrorText(error)
        PrimaryButton("Save", {
            error = null
            onSave(
                Facility(
                    id = facility?.id ?: 0, kind = kind, name = name.trim(), note = note.trim(), open = open, close = close,
                    minutes = minutes, capacity = capacity.toIntOrNull() ?: 1, pricePaise = pricePaise ?: 0, active = active,
                ),
            ) { error = it }
        }, enabled = name.isNotBlank() && pricePaise != null && HHMM.matches(open) && HHMM.matches(close) && (capacity.toIntOrNull() ?: 0) in 1..500, modifier = Modifier.fillMaxWidth())
    }
}
