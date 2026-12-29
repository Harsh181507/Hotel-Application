package com.hotelconcierge.app.ui.staff

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.PanTool
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.hotelconcierge.app.data.Api
import com.hotelconcierge.app.data.HkReportLine
import com.hotelconcierge.app.data.HkSetup
import com.hotelconcierge.app.data.Housekeeper
import com.hotelconcierge.app.data.jsonOf
import com.hotelconcierge.app.ui.DUTY
import com.hotelconcierge.app.ui.common.EmptyState
import com.hotelconcierge.app.ui.common.Field
import com.hotelconcierge.app.ui.common.HcCard
import com.hotelconcierge.app.ui.common.HcChip
import com.hotelconcierge.app.ui.common.Loading
import com.hotelconcierge.app.ui.common.RoomBadge
import com.hotelconcierge.app.ui.common.SecondaryButton
import com.hotelconcierge.app.ui.common.SectionLabel
import com.hotelconcierge.app.ui.common.StatusPill
import com.hotelconcierge.app.ui.common.Tone
import com.hotelconcierge.app.ui.theme.HC
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

private const val HK = "/api/staff/housekeeping"

/** Auto or Manual, and whether this housekeeper is on duty. Follows changes made on other phones. */
@Composable
fun rememberHkSetup(): Pair<HkSetup, (HkSetup) -> Unit> {
    var setup by remember { mutableStateOf(HkSetup()) }
    suspend fun load() { runCatching { Api.get<HkSetup>("$HK/setup") }.onSuccess { setup = it } }
    LaunchedEffect(Unit) { load() }
    OnLive("hk:changed") { load() }
    return setup to { setup = it }
}

/** The manager's autopilot. Only shown once the hotel has a housekeeping manager. */
@Composable
fun ModeSwitch(setup: HkSetup, onChange: (HkSetup) -> Unit) {
    if (!setup.hasManager) return
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    fun choose(mode: String) {
        if (mode == setup.mode) return
        scope.launch {
            runCatching { Api.put<HkSetup>("$HK/mode", jsonOf("mode" to mode)) }
                .onSuccess { onChange(it.copy(duty = setup.duty)) }
                .onFailure { toast(it.message ?: "Failed") }
        }
    }
    HcCard(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                HcChip("Auto", setup.mode == "auto", { choose("auto") }, Icons.Outlined.Bolt)
                HcChip("Manual", setup.mode == "manual", { choose("manual") }, Icons.Outlined.PanTool)
            }
            Text(
                if (setup.mode == "manual") "New jobs ring the manager, who chooses one housekeeper. If nobody is chosen in 3 minutes, the app chooses."
                else "New jobs ring every housekeeper on duty. The first to accept takes it.",
                color = HC.Muted, style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@Composable
private fun DutyChips(duty: String, onChoose: (String) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("on" to "On duty", "break" to "Break", "off" to "Off duty").forEach { (key, label) ->
            HcChip(label, duty == key, { if (duty != key) onChoose(key) })
        }
    }
}

/** The housekeeper's own switch, on top of their screens. */
@Composable
fun DutyBar(setup: HkSetup, onChange: (HkSetup) -> Unit) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    val color = when (setup.duty) { "on" -> HC.GreenSoft; "break" -> HC.AmberSoft; else -> HC.Surface2 }
    Column(Modifier.fillMaxWidth().background(color).padding(horizontal = 16.dp, vertical = 4.dp)) {
        DutyChips(setup.duty) { duty ->
            scope.launch {
                runCatching { Api.send("PUT", "$HK/duty", jsonOf("duty" to duty)) }
                    .onSuccess { onChange(setup.copy(duty = duty)) }
                    .onFailure { toast(it.message ?: "Failed") }
            }
        }
        Text(
            when (setup.duty) { "on" -> "You get new jobs."; "break" -> "No new jobs until you are back."; else -> "You get no jobs. Tap “On duty” when you start." },
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

@Composable
private fun PersonStatus(p: Housekeeper) {
    if (p.duty != "on") DUTY[p.duty]?.let { (label, tone) -> StatusPill(label, tone) }
    else if (p.jobs == 0) StatusPill("Free", Tone.Green)
    else StatusPill("Busy, ${p.jobs} job${if (p.jobs == 1) "" else "s"}", Tone.Blue)
}

/** What is being given to somebody: guest requests or rooms. */
data class Giving(
    val title: String, val detail: String = "", val floor: String = "", val not: List<Int> = emptyList(), val current: Int? = null,
    val requestIds: List<Int> = emptyList(), val roomIds: List<Int> = emptyList(),
)

/** Choose one housekeeper by name, best choice first. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AssignSheet(job: Giving, onClose: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    var people by remember { mutableStateOf<List<Housekeeper>?>(null) }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(job) {
        people = runCatching { Api.get<List<Housekeeper>>("$HK/staff?floor=${java.net.URLEncoder.encode(job.floor, "UTF-8")}&not=${job.not.joinToString(",")}") }.getOrDefault(emptyList())
    }
    ModalBottomSheet(onDismissRequest = onClose, containerColor = HC.Surface, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.padding(horizontal = 20.dp).padding(bottom = 28.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(job.title, style = MaterialTheme.typography.titleLarge)
            if (job.detail.isNotBlank()) Text(job.detail, modifier = Modifier.fillMaxWidth().background(HC.Bg, RoundedCornerShape(12.dp)).padding(10.dp))
            Field(note, { note = it.take(200) }, "Note for the housekeeper (optional)", placeholder = "e.g. 2 bath towels", modifier = Modifier.fillMaxWidth())
            SectionLabel("Who should do it?")
            val list = people
            if (list == null) Loading(Modifier.fillMaxWidth().height(120.dp))
            else if (list.isEmpty()) Text("No housekeepers yet. Add them in More → Team.", color = HC.Muted)
            else list.forEach { p ->
                val best = p.suggested && p.id != job.current
                val can = !busy && p.duty == "on" && p.id != job.current
                Surface(
                    onClick = {
                        busy = true
                        scope.launch {
                            runCatching {
                                Api.send("POST", "$HK/assign", jsonOf("staffId" to p.id, "requestIds" to job.requestIds, "roomIds" to job.roomIds, "note" to note.trim()))
                            }.onSuccess { toast("Given to ${p.name}"); onDone(); onClose() }.onFailure { toast(it.message ?: "Failed"); busy = false }
                        }
                    },
                    enabled = can, shape = RoundedCornerShape(14.dp), color = if (best) HC.GreenSoft else HC.Surface,
                    border = BorderStroke(1.5.dp, if (best) HC.Green else HC.Border),
                ) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        RoomBadge(p.name.take(1).uppercase(), 38)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(p.name, fontWeight = FontWeight.SemiBold, color = if (can) HC.Text else HC.Muted)
                            val line = if (p.id == job.current) "Has it now" else if (p.id in job.not) "Said they can't do it"
                            else listOfNotNull("Best choice".takeIf { best }, "floor ${p.floors}".takeIf { p.floors.isNotBlank() }).joinToString(" · ")
                            if (line.isNotEmpty()) Text(line, color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                        }
                        PersonStatus(p)
                    }
                }
            }
        }
    }
}

private val REASONS = listOf("I am busy with another room", "I am on another floor", "The guest asked me to come later", "Something is missing", "My shift is over")

/** "Can't do it": the job goes back to the manager, or to the others. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DeclineSheet(title: String, path: String, onClose: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    var other by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    fun send(reason: String) {
        busy = true
        scope.launch {
            runCatching { Api.send("POST", path, jsonOf("reason" to reason)) }
                .onSuccess { toast("Handed back"); onDone(); onClose() }
                .onFailure { toast(it.message ?: "Failed"); busy = false }
        }
    }
    ModalBottomSheet(onDismissRequest = onClose, containerColor = HC.Surface, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.padding(horizontal = 20.dp).padding(bottom = 28.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            Text("Why? The job then goes to somebody else.", color = HC.Muted)
            REASONS.forEach { r ->
                Surface(onClick = { send(r) }, enabled = !busy, shape = RoundedCornerShape(14.dp), color = HC.Surface, border = BorderStroke(1.dp, HC.Border)) {
                    Text(r, Modifier.fillMaxWidth().padding(14.dp))
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Field(other, { other = it.take(200) }, "Another reason", modifier = Modifier.weight(1f))
                Spacer(Modifier.width(8.dp))
                SecondaryButton("Send", { if (other.isNotBlank() && !busy) send(other.trim()) })
            }
        }
    }
}

private val dayText = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)
private fun done(n: Int, what: String, minutes: Int?) =
    "$n $what${if (n == 1) "" else "s"}" + when { minutes == null -> ""; minutes < 1 -> ", under 1 min each"; else -> ", $minutes min each" }

/** Who is on duty and what they have now, and the report of one day. Front desk and housekeeping manager. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HousekeepersScreen(onBack: (() -> Unit)? = null) {
    val scope = rememberCoroutineScope()
    val toast = rememberToast()
    val (setup, setSetup) = rememberHkSetup()
    var people by remember { mutableStateOf<List<Housekeeper>?>(null) }
    var report by remember { mutableStateOf<List<HkReportLine>>(emptyList()) }
    var day by remember { mutableStateOf<LocalDate?>(null) } // null = today, in the hotel's time zone

    suspend fun load() {
        people = runCatching { Api.get<List<Housekeeper>>("$HK/staff").sortedBy { it.name } }.getOrDefault(people ?: emptyList())
        runCatching { Api.get<List<HkReportLine>>("$HK/report" + (day?.let { "?day=$it" } ?: "")) }.onSuccess { report = it }
    }
    LaunchedEffect(day) { load() }
    OnLive("request:updated", "room:updated", "hk:changed") { load() }

    val shown = day ?: report.firstOrNull()?.let { LocalDate.parse(it.day) } ?: LocalDate.now()
    Column(Modifier.fillMaxSize()) {
        StaffHeader("Housekeepers", onBack = onBack)
        val list = people ?: return@Column Loading()
        if (list.isEmpty()) return@Column EmptyState(Icons.Outlined.Groups, "No housekeepers yet. The admin adds them in Team.")
        LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
            item { ModeSwitch(setup, setSetup) }
            items(list, key = { it.id }) { p ->
                HcCard(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(p.name, style = MaterialTheme.typography.titleMedium)
                                Text(
                                    listOfNotNull("Floor ${p.floors}".takeIf { p.floors.isNotBlank() }, "${p.openRooms} room${if (p.openRooms == 1) "" else "s"}", "${p.openRequests} request${if (p.openRequests == 1) "" else "s"}").joinToString(" · "),
                                    color = HC.Muted, style = MaterialTheme.typography.bodySmall,
                                )
                            }
                            PersonStatus(p)
                        }
                        DutyChips(p.duty) { duty ->
                            scope.launch {
                                runCatching { Api.send("PUT", "$HK/duty", jsonOf("staffId" to p.id, "duty" to duty)) }
                                    .onSuccess { load() }.onFailure { toast(it.message ?: "Failed") }
                            }
                        }
                    }
                }
            }
            item {
                Row(Modifier.padding(start = 18.dp, end = 8.dp, top = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Daily report", style = MaterialTheme.typography.titleLarge)
                        Text("${shown.format(dayText)} · ${report.sumOf { it.rooms + it.requests }} done", color = HC.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    IconButton(onClick = { day = shown.minusDays(1) }) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, "Day before") }
                    IconButton(onClick = { day = shown.plusDays(1).takeIf { it.isBefore(LocalDate.now()) } }) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, "Next day") }
                }
            }
            items(report, key = { "report-${it.id}" }) { r ->
                HcCard(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Column(Modifier.fillMaxWidth().padding(14.dp)) {
                        Text(r.name, style = MaterialTheme.typography.titleMedium)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(18.dp)) {
                            Text(done(r.rooms, "room", r.roomMinutes), style = MaterialTheme.typography.bodyMedium)
                            Text(done(r.requests, "request", r.requestMinutes), style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
        }
    }
}
