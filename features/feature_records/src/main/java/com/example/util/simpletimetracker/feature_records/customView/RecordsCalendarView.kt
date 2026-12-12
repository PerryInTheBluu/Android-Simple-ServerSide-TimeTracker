package com.example.util.simpletimetracker.feature_records.customView

import android.animation.ArgbEvaluator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.os.Parcelable
import android.text.TextUtils
import android.util.AttributeSet
import android.util.TypedValue
import android.view.ContextThemeWrapper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.appcompat.widget.AppCompatTextView
import androidx.core.content.withStyledAttributes
import androidx.core.graphics.drawable.toDrawable
import androidx.core.graphics.withTranslation
import com.example.util.simpletimetracker.core.utils.CalendarIntersectionCalculator
import com.example.util.simpletimetracker.core.utils.DELAY_DATA_LOAD_MS
import com.example.util.simpletimetracker.domain.extension.orZero
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.record.RecordViewData
import com.example.util.simpletimetracker.feature_base_adapter.runningRecord.RunningRecordViewData
import com.example.util.simpletimetracker.feature_records.R
import com.example.util.simpletimetracker.feature_views.ColorUtils
import com.example.util.simpletimetracker.feature_views.IconView
import com.example.util.simpletimetracker.feature_views.ScaleDetector
import com.example.util.simpletimetracker.feature_views.SingleTapDetector
import com.example.util.simpletimetracker.feature_views.SwipeDetector
import com.example.util.simpletimetracker.feature_views.extension.dpToPx
import com.example.util.simpletimetracker.feature_views.extension.getBitmapFromView
import com.example.util.simpletimetracker.feature_views.extension.measureExactly
import com.example.util.simpletimetracker.feature_views.extension.setForegroundSpan
import com.example.util.simpletimetracker.feature_views.extension.toSpannableString
import com.example.util.simpletimetracker.feature_views.isHorizontal
import com.example.util.simpletimetracker.feature_views.viewData.RecordTypeIcon
import kotlinx.parcelize.Parcelize
import java.util.concurrent.TimeUnit

class RecordsCalendarView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : View(
    context,
    attrs,
    defStyleAttr,
) {

    // Attrs
    private var nameTextSize: Float = 0f
    private var nameTextColor: Int = 0
    private var itemTagColor: Int = 0
    private var legendTextSize: Float = 0f
    private var legendTextColor: Int = 0
    private var legendLineColor: Int = 0
    private var legendLineSecondaryColor: Int = 0
    private var currentTimeLegendColor: Int = 0
    private var currentTimeLegendWidth: Float = 0f
    private var iconMaxSize: Int = 0
    private var reverseOrder: Boolean = false
    private var recordsCount: Int = 0
    private var columnsCount: Int = 0
    // End of attrs

    private var isScaling: Boolean = false
    private var isSwiping: Boolean = false
    private var scaleFactor: Float = 1f
    private var lastScaleFactor: Float = 1f
    private var panFactor: Float = 0f
    private var lastPanFactor: Float = 0f
    private var swipeStartOffset: Float = 0f
    private var swipeStartPanFactor: Float = 0f
    private var shouldRebaseSwipeAfterScaleStop: Boolean = false
    private var legendTextWidth: Float = 0f
    private var legendTextHeight: Float = 0f
    private var legendTopTextHeight: Float = 0f
    private var legendMinutesTextHeight: Float = 0f
    private var chartLeftBound: Float = 0f
    private var chartRightBound: Float = 0f
    private var chartTopBound: Float = 0f
    private var chartBottomBound: Float = 0f
    private var chartHeight: Float = 0f
    private var columnWidth: Float = 0f
    private val legendTextPadding: Float = 2.dpToPx().toFloat()
    private val legendTopTextPadding: Float = 4.dpToPx().toFloat()
    private val legendMinutesTextPadding: Float = 4.dpToPx().toFloat()
    private val recordCornerRadius: Float = 8.dpToPx().toFloat()
    private val recordVerticalPadding: Float = 2.dpToPx().toFloat()
    private val recordHorizontalPadding: Float = 4.dpToPx().toFloat()
    private val paddingBetweenDays: Float = 1.dpToPx().toFloat()
    private val multiSelectedRecordIndicatorWidth: Float = 8.dpToPx().toFloat()
    private val dayInMillis = TimeUnit.DAYS.toMillis(1)
    private var endOfDayShift: Long = 0L

    /**
     * Length of the visible window from the shifted day start. The
     * endOfDayShift is the absolute end of day in milliseconds from
     * midnight; 0 means the full day.
     */
    private val axisLen: Long
        get() {
            if (endOfDayShift <= 0L) return dayInMillis
            val window = ((endOfDayShift - startOfDayShift) % dayInMillis + dayInMillis) % dayInMillis
            return if (window > 0L) window else dayInMillis
        }
    private val hourInMillis = TimeUnit.HOURS.toMillis(1)
    private var selectedRecord: RecordsCalendarViewData.Point.Data? = null
    private var selectedRecordColor: Int = 0
    private var resetSelectedRecordRunnable: Runnable? = null
    private var isMilitary: Boolean = false

    // Hour number to full hour text, ex. 03 to 03:00 / 03 to 03 am
    private var hours: List<HourLegend> = emptyList()

    private val recordPaint: Paint = Paint()
    private val legendTextPaint: Paint = Paint()
    private val legendTopTextPaint: Paint = Paint()
    private val legendMinutesTextPaint: Paint = Paint()
    private val linePaint: Paint = Paint()
    private val lineSecondaryPaint: Paint = Paint()
    private val currentTimelinePaint: Paint = Paint()

    private val bounds: Rect = Rect(0, 0, 0, 0)
    private val textBounds: Rect = Rect(0, 0, 0, 0)
    private val recordBounds: RectF = RectF(0f, 0f, 0f, 0f)
    private val slotPaint: Paint = Paint().apply { alpha = SLOT_ALPHA }
    private val slotBounds: RectF = RectF(0f, 0f, 0f, 0f)
    private val slotTextPaint: Paint = Paint().apply {
        isAntiAlias = true
        isFakeBoldText = true
    }
    private val slotSymbolPaint: Paint = Paint().apply {
        isAntiAlias = true
        style = Paint.Style.STROKE
        strokeWidth = 3f
    }
    private var data: List<Column> = emptyList()
    private val dataSize: Int get() = data.size.takeUnless { it == 0 } ?: 1
    private var shouldDrawTopLegends: Boolean = false
    private var currentTime: Long? = null
    private var startOfDayShift: Long = 0
    private var viewData: RecordsCalendarViewData? = null
    private val iconView: IconView = IconView(ContextThemeWrapper(context, R.style.AppTheme))
    private var clickListener: (ViewHolderType) -> Unit = {}
    private var slotClickListener: (RecordsCalendarViewData.Slot) -> Unit = {}
    private var slotLongClickListener: (RecordsCalendarViewData.Slot) -> Unit = {}
    private var emptyLongPressListener: () -> Unit = {}
    private val slotBoxes: MutableList<Pair<RectF, RecordsCalendarViewData.Slot>> = mutableListOf()
    private val slotDecorations: MutableList<Pair<RecordsCalendarViewData.Slot, RectF>> = mutableListOf()
    private val slotSymbolPath: Path = Path()
    private var longClickListener: (ViewHolderType) -> Unit = {}

    private val nameTextView: AppCompatTextView by lazy {
        getTextView(
            textColor = nameTextColor,
            typeface = Typeface.DEFAULT_BOLD,
            widthLayoutParams = ViewGroup.LayoutParams.WRAP_CONTENT,
        )
    }
    private val durationTextView: AppCompatTextView by lazy {
        getTextView(
            textColor = itemTagColor,
            typeface = Typeface.DEFAULT_BOLD,
            widthLayoutParams = ViewGroup.LayoutParams.WRAP_CONTENT,
        )
    }
    private val timeTextView: AppCompatTextView by lazy {
        getTextView(
            textColor = itemTagColor,
            typeface = Typeface.DEFAULT,
            widthLayoutParams = ViewGroup.LayoutParams.WRAP_CONTENT,
        )
    }
    private val commentTextView: AppCompatTextView by lazy {
        getTextView(
            textColor = itemTagColor,
            typeface = Typeface.DEFAULT,
            widthLayoutParams = ViewGroup.LayoutParams.MATCH_PARENT,
        )
    }

    private val availableMinutesRanges: List<List<Int>> = listOf(
        (0..60).step(1),
        (0..60).step(5),
        (0..60).step(10),
        (0..60).step(15),
        (0..60).step(20),
        (0..60).step(30),
    ).map {
        it.toList().drop(1).dropLast(1)
    }

    private val singleTapDetector = SingleTapDetector(
        context = context,
        onSingleTap = ::onEventClick,
        onLongPress = ::onEventLongClick,
    )
    private val scaleDetector = ScaleDetector(
        context = context,
        onScaleStart = ::onEventScaleStart,
        onScaleChanged = ::onEventScaleChanged,
        onScaleStop = ::onEventScaleStop,
    )
    private val swipeDetector = SwipeDetector(
        context = context,
        onSlideStart = ::onEventSwipeStart,
        onSlide = ::onEventSwipe,
        onSlideStop = ::onEventSwipeStop,
    )

    init {
        initArgs(context, attrs, defStyleAttr)
        initPaint()
        initEditMode()
    }

    override fun onSaveInstanceState(): Parcelable {
        val superState = super.onSaveInstanceState()
        return SavedState(
            superSavedState = superState,
            scaleFactor = scaleFactor,
            lastScaleFactor = lastScaleFactor,
            panFactor = panFactor,
            lastPanFactor = lastPanFactor,
        )
    }

    override fun onRestoreInstanceState(state: Parcelable?) {
        val savedState = state as? SavedState
        super.onRestoreInstanceState(savedState?.superSavedState ?: state)
        scaleFactor = savedState?.scaleFactor ?: 1f
        lastScaleFactor = savedState?.lastScaleFactor ?: 1f
        panFactor = savedState?.panFactor.orZero()
        lastPanFactor = savedState?.lastPanFactor.orZero()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = resolveSize(0, widthMeasureSpec)
        val h = resolveSize(w, heightMeasureSpec)

        setMeasuredDimension(w, h)
    }

    override fun onDraw(canvas: Canvas) {
        if (data.isEmpty()) return

        val w = width.toFloat()
        val h = height.toFloat()

        calculateDimensions(w, h)
        drawTopLegend(canvas)
        drawSideLegend(canvas)
        slotBoxes.clear()
        data.forEachIndexed { index, column ->
            drawSlots(
                canvas = canvas,
                slots = column.slots,
                index = index,
            )
            drawData(
                canvas = canvas,
                data = column.data,
                index = index,
            )
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        var handled = false

        when (event.action) {
            MotionEvent.ACTION_DOWN -> handled = true
        }

        return handled or
            singleTapDetector.onTouchEvent(event) or
            swipeDetector.onTouchEvent(event) or
            scaleDetector.onTouchEvent(event)
    }

    fun setClickListener(listener: (ViewHolderType) -> Unit) {
        this.clickListener = listener
    }

    fun setLongClickListener(listener: (ViewHolderType) -> Unit) {
        this.longClickListener = listener
    }

    fun setSlotClickListener(listener: (RecordsCalendarViewData.Slot) -> Unit) {
        this.slotClickListener = listener
    }

    fun setSlotLongClickListener(listener: (RecordsCalendarViewData.Slot) -> Unit) {
        this.slotLongClickListener = listener
    }

    fun setEmptyLongPressListener(listener: () -> Unit) {
        this.emptyLongPressListener = listener
    }

    fun setData(viewData: RecordsCalendarViewData) {
        if (this.viewData == viewData) return
        this.viewData = viewData
        currentTime = viewData.currentTime
        startOfDayShift = viewData.startOfDayShift
        endOfDayShift = viewData.endOfDayShift
        reverseOrder = viewData.reverseOrder
        shouldDrawTopLegends = viewData.shouldDrawTopLegends
        isMilitary = viewData.isMilitary
        data = viewData.points.map(::processData)
        calculateHoursData()
        invalidate()
    }

    fun reset() {
        scaleFactor = 1f
        lastScaleFactor = 1f
        panFactor = 0f
        lastPanFactor = 0f
        invalidate()
    }

    fun getScaleState(): ScaleState {
        return ScaleState(
            scaleFactor = scaleFactor,
            panFactor = panFactor,
        )
    }

    fun setScaleState(state: ScaleState) {
        scaleFactor = state.scaleFactor
        lastScaleFactor = state.scaleFactor
        panFactor = state.panFactor
        lastPanFactor = state.panFactor
        invalidate()
    }

    private fun initArgs(
        context: Context,
        attrs: AttributeSet? = null,
        defStyleAttr: Int = 0,
    ) {
        context
            .withStyledAttributes(attrs, R.styleable.RecordsCalendarView, defStyleAttr, 0) {
                nameTextSize =
                    getDimensionPixelSize(R.styleable.RecordsCalendarView_calendarTextSize, 14).toFloat()
                nameTextColor =
                    getColor(R.styleable.RecordsCalendarView_calendarTextColor, Color.WHITE)
                itemTagColor =
                    getColor(R.styleable.RecordsCalendarView_calendarTagColor, Color.WHITE)
                legendTextSize =
                    getDimensionPixelSize(R.styleable.RecordsCalendarView_calendarLegendTextSize, 14).toFloat()
                legendTextColor =
                    getColor(R.styleable.RecordsCalendarView_calendarLegendTextColor, Color.BLACK)
                legendLineColor =
                    getColor(R.styleable.RecordsCalendarView_calendarLegendLineColor, Color.BLACK)
                legendLineSecondaryColor =
                    getColor(R.styleable.RecordsCalendarView_calendarLegendLineSecondaryColor, Color.BLACK)
                currentTimeLegendColor =
                    getColor(R.styleable.RecordsCalendarView_calendarCurrentTimeLegendColor, Color.RED)
                currentTimeLegendWidth =
                    getDimensionPixelSize(R.styleable.RecordsCalendarView_calendarCurrentTimeLegendWidth, 0).toFloat()
                iconMaxSize =
                    getDimensionPixelSize(R.styleable.RecordsCalendarView_calendarIconMaxSize, 0)

                if (hasValue(R.styleable.RecordsCalendarView_calendarReverseOrder)) {
                    reverseOrder = getBoolean(R.styleable.RecordsCalendarView_calendarReverseOrder, false)
                }

                if (hasValue(R.styleable.RecordsCalendarView_calendarRecordsCount)) {
                    recordsCount = getInt(R.styleable.RecordsCalendarView_calendarRecordsCount, 0)
                }

                if (hasValue(R.styleable.RecordsCalendarView_calendarColumnsCount)) {
                    columnsCount = getInt(R.styleable.RecordsCalendarView_calendarColumnsCount, 0)
                }
            }
    }

    private fun initPaint() {
        recordPaint.apply {
            isAntiAlias = true
        }
        legendTextPaint.apply {
            isAntiAlias = true
            color = legendTextColor
            textSize = legendTextSize
        }
        legendTopTextPaint.apply {
            isAntiAlias = true
            color = legendTextColor
            textSize = legendTextSize
            typeface = Typeface.DEFAULT_BOLD
        }
        legendMinutesTextPaint.apply {
            isAntiAlias = true
            color = legendTextColor
            textSize = legendTextSize * 0.8f
        }
        slotTextPaint.apply {
            isAntiAlias = true
            isFakeBoldText = true
            // The constructor time legend height is not resolved yet, so
            // the title size is set here; a slot title is slightly bigger
            // than the legend text.
            textSize = legendTextSize * 1.1f
        }
        linePaint.apply {
            isAntiAlias = true
            color = legendLineColor
        }
        lineSecondaryPaint.apply {
            isAntiAlias = true
            color = legendLineSecondaryColor
        }
        currentTimelinePaint.apply {
            isAntiAlias = true
            color = currentTimeLegendColor
            strokeWidth = currentTimeLegendWidth
        }
    }

    private fun calculateDimensions(w: Float, h: Float) {
        val defaultLegendText = if (isMilitary) "00:00" else "00 am"
        legendTextWidth = legendTextPaint.measureText(defaultLegendText)

        legendTextPaint.getTextBounds(defaultLegendText, 0, defaultLegendText.length, textBounds)
        legendTextHeight = textBounds.height().toFloat()

        legendTopTextPaint.getTextBounds(defaultLegendText, 0, defaultLegendText.length, textBounds)
        legendTopTextHeight = textBounds.height().toFloat()

        legendMinutesTextPaint.getTextBounds(defaultLegendText, 0, defaultLegendText.length, textBounds)
        legendMinutesTextHeight = textBounds.height().toFloat()

        // Chart dimensions
        chartLeftBound = legendTextPadding
        chartRightBound = w - legendTextWidth - 2 * legendTextPadding
        columnWidth = (chartRightBound - chartLeftBound) / dataSize

        chartTopBound = if (shouldDrawTopLegends) {
            legendTopTextHeight + 2 * legendTopTextPadding
        } else {
            0f
        }
        chartBottomBound = h
        chartHeight = chartBottomBound - chartTopBound
    }

    /**
     * Timetable slots are drawn as translucent bands behind the record
     * bars: an attended lecture is covered by its record, a missed one
     * stays visible as an empty band.
     */
    private fun drawSlots(
        canvas: Canvas,
        slots: List<RecordsCalendarViewData.Slot>,
        index: Int,
    ) {
        // First pass: band fills and hit boxes. Texts and symbols are drawn
        // in a second pass so overlapping bands never cover each other's
        // decorations with their translucent fill.
        slotDecorations.clear()
        slots.forEach { slot ->
            if (slot.start >= axisLen) return@forEach
            val clampedEnd = slot.end.coerceAtMost(axisLen)
            val boxHeight = chartHeight * (clampedEnd - slot.start) / axisLen
            val boxShift = chartHeight * slot.start / axisLen
            val boxLeft = chartLeftBound + columnWidth * index
            val boxRight = boxLeft + columnWidth
            val boxBottom = if (reverseOrder) {
                chartTopBound + (boxShift + boxHeight) * scaleFactor
            } else {
                chartTopBound + (chartHeight - boxShift) * scaleFactor
            }.let { it + panFactor }
            val boxTop = boxBottom - boxHeight * scaleFactor

            if (boxBottom < chartTopBound || boxTop > height) return@forEach

            slotPaint.color = slot.color
            // setColor replaces the paint alpha; reapply the band translucency.
            slotPaint.alpha = SLOT_ALPHA
            slotBounds.set(
                boxLeft + (paddingBetweenDays / 2),
                boxTop,
                boxRight - (paddingBetweenDays / 2),
                boxBottom,
            )
            canvas.drawRoundRect(
                slotBounds,
                recordCornerRadius,
                recordCornerRadius,
                slotPaint,
            )
            val boxCopy = RectF(slotBounds)
            slotBoxes.add(boxCopy to slot)
            slotDecorations.add(slot to boxCopy)
        }

        // Second pass: titles and status symbols, protected against
        // overlaps between bands.
        slotTextRects.clear()
        slotDecorations.forEach { (slot, bounds) -> drawSlotText(canvas, slot, bounds) }
    }

    /** Rects already used by slot titles of the current column draw. */
    private val slotTextRects: MutableList<RectF> = mutableListOf()

    /**
     * Name and short type label on the band and a status symbol at the
     * right edge: circle = upcoming, check mark = attended, cross = missed.
     */
    private fun drawSlotText(
        canvas: Canvas,
        slot: RecordsCalendarViewData.Slot,
        bounds: RectF,
    ) {
        // Status symbol on the right edge of the band.
        val size = legendTextHeight * 1.6f
        slotSymbolPaint.strokeWidth = size / 8f
        val padding = recordHorizontalPadding
        val centerX = bounds.right - padding - size / 2
        val centerY = bounds.centerY()
        when (slot.state) {
            RecordsCalendarViewData.Slot.STATE_ATTENDED -> {
                slotSymbolPaint.color = slot.color
                // Check mark.
                val half = size / 2
                canvas.drawLine(
                    centerX - half,
                    centerY,
                    centerX - half / 4,
                    centerY + half / 2,
                    slotSymbolPaint,
                )
                canvas.drawLine(
                    centerX - half / 4,
                    centerY + half / 2,
                    centerX + half,
                    centerY - half / 2,
                    slotSymbolPaint,
                )
            }
            RecordsCalendarViewData.Slot.STATE_MISSED -> {
                slotSymbolPaint.color = slot.color
                // Symmetric cross.
                val half = size / 2
                canvas.drawLine(
                    centerX - half,
                    centerY - half,
                    centerX + half,
                    centerY + half,
                    slotSymbolPaint,
                )
                canvas.drawLine(
                    centerX + half,
                    centerY - half,
                    centerX - half,
                    centerY + half,
                    slotSymbolPaint,
                )
            }
            RecordsCalendarViewData.Slot.STATE_RUNNING -> {
                slotSymbolPaint.color = slot.color
                // Play triangle: the slot is currently running.
                val half = size / 2.4f
                slotSymbolPath.reset()
                slotSymbolPath.moveTo(centerX - half * 0.7f, centerY - half)
                slotSymbolPath.lineTo(centerX - half * 0.7f, centerY + half)
                slotSymbolPath.lineTo(centerX + half, centerY)
                slotSymbolPath.close()
                canvas.drawPath(slotSymbolPath, slotSymbolPaint)
            }
            else -> {
                slotSymbolPaint.color = slot.color
                // Open circle.
                canvas.drawCircle(centerX, centerY, size / 2, slotSymbolPaint)
            }
        }

        // Title: name and short type label, drawn only if it fits the band
        // and never on top of the title of another band of the same column.
        val textSize = slotTextPaint.textSize
        val minBandHeight = textSize * 1.6f
        if (bounds.height() < minBandHeight) return

        val symbolSpace = size + padding * 2
        val maxTextWidth = bounds.width() - 2 * (recordHorizontalPadding + legendTextPadding) - symbolSpace
        if (maxTextWidth <= 0) return

        val fullText = "${slot.name} ${slot.typeLabel}".trim()
        var text = ellipsize(fullText, maxTextWidth)
        if (text.isEmpty()) return

        val textHeight = textSize * 0.75f
        var textTop = bounds.top + padding / 2
        // Move the title below titles that are already drawn so
        // overlapping bands never produce overlapping texts.
        slotTextRects.forEach { used ->
            while (textTop < used.bottom && textTop + textHeight > used.top &&
                used.intersects(bounds.left, textTop, bounds.right, textTop + textHeight)
            ) {
                textTop = used.bottom + 1f
            }
        }
        if (textTop + textHeight > bounds.bottom) return

        val textX = bounds.left + recordHorizontalPadding + legendTextPadding
        val textY = textTop + textHeight * 0.9f
        // The band fill is translucent, so the band color is hard to read;
        // titles use the same text color as the record names.
        slotTextPaint.color = nameTextColor
        canvas.save()
        // The title never leaves its band, even when the text would be
        // wider than the band.
        canvas.clipRect(bounds)
        canvas.drawText(text, textX, textY, slotTextPaint)
        canvas.restore()
        slotTextRects.add(
            RectF(
                bounds.left,
                textTop,
                bounds.left + slotTextPaint.measureText(text),
                textTop + textHeight,
            ),
        )
    }

    /** Cuts the text with an ellipsis until it fits the given width in a single native breakText call. */
    private fun ellipsize(text: String, maxWidth: Float): String {
        if (slotTextPaint.measureText(text) <= maxWidth) return text
        val ellipsis = "..."
        val ellipsisWidth = slotTextPaint.measureText(ellipsis)
        val available = maxWidth - ellipsisWidth
        if (available <= 0f) return ""
        val count = slotTextPaint.breakText(text, true, available, null)
        if (count <= 0) return ""
        return text.substring(0, count) + ellipsis
    }

    private fun drawData(
        canvas: Canvas,
        data: List<Data>,
        index: Int,
    ) {
        val ellipsizedNameCutoff = iconMaxSize * 2

        var boxHeight: Float
        var boxShift: Float
        var boxWidth: Float
        var boxLeft: Float
        var boxRight: Float
        var boxTop: Float
        var boxBottom: Float
        var isSelectedViewWidth: Float

        var iconLeft: Int
        var iconRight: Int
        var iconTop: Int
        var iconBottom: Int

        var textWidth: Float
        var textHeight: Int
        var timesTextHeight: Int
        var textLeft: Float
        var textTop: Float
        var availableHeight: Float
        var availableWidth: Float
        var newMaxLines: Int

        data.forEach { item ->
            var iconDrawn = false
            var timesDrawn = false
            var durationInSeparateLine = false
            var nameIsEllipsized = false

            /************
             * Draw box *
             ************/
            if (item.point.start >= axisLen) return@forEach
            boxHeight = chartHeight * (item.point.end.coerceAtMost(axisLen) - item.point.start) / axisLen
            boxShift = chartHeight * item.point.start / axisLen
            boxWidth = columnWidth / item.columnCount
            boxLeft = chartLeftBound +
                columnWidth * index +
                boxWidth * (item.columnNumber - 1)
            boxRight = boxLeft + boxWidth
            boxBottom = if (reverseOrder) {
                chartTopBound + (boxShift + boxHeight) * scaleFactor
            } else {
                chartTopBound + (chartHeight - boxShift) * scaleFactor
            }.let { it + panFactor }
            boxTop = boxBottom - boxHeight * scaleFactor

            // Save coordinates for click event.
            item.boxLeft = boxLeft
            item.boxTop = boxTop
            item.boxRight = boxRight
            item.boxBottom = boxBottom

            // Skip drawing off-screen items when zoomed/panned.
            if (boxBottom < chartTopBound || boxTop > height) return@forEach

            if (item.point.isSelected) {
                isSelectedViewWidth = multiSelectedRecordIndicatorWidth
                recordPaint.color = currentTimeLegendColor
                recordBounds.set(
                    boxLeft + (paddingBetweenDays / 2),
                    boxTop,
                    boxLeft + (paddingBetweenDays / 2) + isSelectedViewWidth - paddingBetweenDays,
                    boxBottom,
                )
                canvas.drawRoundRect(
                    recordBounds,
                    recordCornerRadius,
                    recordCornerRadius,
                    recordPaint,
                )
            } else {
                isSelectedViewWidth = 0f
            }
            recordPaint.color = if (selectedRecord == item.point.data) {
                selectedRecordColor
            } else {
                item.point.data.color
            }
            recordBounds.set(
                boxLeft + (paddingBetweenDays / 2) + isSelectedViewWidth,
                boxTop,
                boxRight - (paddingBetweenDays / 2),
                boxBottom,
            )
            canvas.drawRoundRect(
                recordBounds,
                recordCornerRadius,
                recordCornerRadius,
                recordPaint,
            )

            availableHeight = recordBounds.height() - 2 * recordVerticalPadding
            availableWidth = recordBounds.width() - 2 * recordHorizontalPadding

            /*************
             * Draw icon *
             *************/
            // If can fit into box.
            if (iconMaxSize < availableHeight && iconMaxSize < availableWidth) {
                iconLeft = (recordBounds.left + recordHorizontalPadding).toInt()
                iconRight = iconLeft + iconMaxSize
                iconTop = (recordBounds.top + recordVerticalPadding).toInt()
                iconBottom = iconTop + iconMaxSize

                bounds.set(
                    iconLeft, iconTop,
                    iconRight, iconBottom,
                )
                item.drawable?.bounds = bounds
                item.drawable?.draw(canvas)

                iconDrawn = true
                availableWidth = (availableWidth - iconMaxSize - recordHorizontalPadding)
                    .coerceAtLeast(0f)
                availableHeight = (availableHeight - iconMaxSize - recordVerticalPadding)
                    .coerceAtLeast(0f)
            }

            /*************
             * Draw name *
             *************/
            nameTextView.text = getItemName(item.point.data)
            nameTextView.measureText(
                width = 0,
                widthSpec = MeasureSpec.UNSPECIFIED,
            )
            if (nameTextView.measuredWidth > availableWidth) {
                nameIsEllipsized = true
                nameTextView.measureText(
                    width = availableWidth.toInt(),
                    widthSpec = MeasureSpec.EXACTLY,
                )
            }
            // If can fit into box.
            if (
                iconDrawn &&
                (nameTextView.measuredWidth > ellipsizedNameCutoff || !nameIsEllipsized) &&
                (nameTextView.measuredWidth < availableWidth || nameIsEllipsized)
            ) {
                textLeft = recordBounds.left + iconMaxSize + 2 * recordHorizontalPadding
                textTop = recordBounds.top + recordVerticalPadding

                canvas.withTranslation(textLeft, textTop) {
                    nameTextView.draw(this)
                }

                availableWidth = (availableWidth - nameTextView.measuredWidth - recordHorizontalPadding)
                    .coerceAtLeast(0f)
            }

            /*****************
             * Draw duration *
             *****************/
            durationTextView.text = item.point.data.duration
            durationTextView.measureText(
                width = 0,
                widthSpec = MeasureSpec.UNSPECIFIED,
            )
            textHeight = durationTextView.measuredHeight
            // If can fit into box.
            if (
                iconDrawn &&
                durationTextView.measuredWidth < availableWidth
            ) {
                textLeft = recordBounds.right - recordHorizontalPadding - durationTextView.measuredWidth
                textTop = recordBounds.top + recordVerticalPadding

                canvas.withTranslation(textLeft, textTop) {
                    durationTextView.draw(this)
                }
            } else if (
                iconDrawn &&
                textHeight < availableHeight
            ) {
                // Try to draw on separate line.
                val newAvailableWidth = recordBounds.width() - 2 * recordHorizontalPadding
                durationTextView.measureText(
                    width = 0,
                    widthSpec = MeasureSpec.UNSPECIFIED,
                )
                textHeight = durationTextView.measuredHeight
                if (durationTextView.measuredWidth < newAvailableWidth) {
                    durationInSeparateLine = true
                    textLeft = recordBounds.left + recordHorizontalPadding
                    textTop = recordBounds.top + recordVerticalPadding + iconMaxSize

                    canvas.withTranslation(textLeft, textTop) {
                        durationTextView.draw(this)
                    }

                    availableHeight = (availableHeight - textHeight - recordVerticalPadding)
                        .coerceAtLeast(0f)
                }
            }

            /**************
             * Draw times *
             **************/
            availableWidth = recordBounds.width() - 2 * recordHorizontalPadding
            timeTextView.text = getItemTimes(item.point.data)
            timeTextView.measureText(
                width = 0,
                widthSpec = MeasureSpec.UNSPECIFIED,
            )
            timesTextHeight = timeTextView.measuredHeight
            // If can fit into box.
            if (
                iconDrawn &&
                timeTextView.measuredWidth < availableWidth &&
                timesTextHeight < availableHeight
            ) {
                textLeft = recordBounds.left + recordHorizontalPadding
                textTop = recordBounds.top + recordVerticalPadding + iconMaxSize +
                    textHeight.takeIf { durationInSeparateLine }.orZero()

                canvas.withTranslation(textLeft, textTop) {
                    timeTextView.draw(this)
                }

                timesDrawn = true
                availableHeight = (availableHeight - timesTextHeight - recordVerticalPadding)
                    .coerceAtLeast(0f)
            }

            /****************
             * Draw comment *
             ****************/
            if (item.point.data.comment.isNotEmpty()) {
                textWidth = recordBounds.width() - 2 * recordHorizontalPadding
                commentTextView.text = item.point.data.comment
                commentTextView.apply { maxLines = 1 }.measureText(
                    width = textWidth.toInt(),
                    widthSpec = MeasureSpec.EXACTLY,
                    height = 0,
                    heightSpec = MeasureSpec.UNSPECIFIED,
                )
                newMaxLines = (availableHeight / commentTextView.measuredHeight).toInt()
                commentTextView.apply { maxLines = newMaxLines }.measureText(
                    width = textWidth.toInt(),
                    widthSpec = MeasureSpec.EXACTLY,
                    height = availableHeight.toInt(),
                    heightSpec = MeasureSpec.AT_MOST,
                )
                // If can fit into box.
                if (
                    iconDrawn &&
                    commentTextView.measuredHeight < availableHeight
                ) {
                    textLeft = recordBounds.left + recordHorizontalPadding
                    textTop = recordBounds.top + recordVerticalPadding + iconMaxSize +
                        textHeight.takeIf { durationInSeparateLine }.orZero() +
                        timesTextHeight.takeIf { timesDrawn }.orZero()

                    canvas.withTranslation(textLeft, textTop) {
                        commentTextView.draw(this)
                    }
                }
            }
        }
    }

    @SuppressLint("UseKtx")
    private fun drawTopLegend(canvas: Canvas) {
        if (!shouldDrawTopLegends) return

        var currentText: String
        var textWidth: Float
        var textLeft: Float

        canvas.save()
        canvas.translate(0f, panFactor)

        data.forEachIndexed { index, column ->
            legendTopTextPaint.color = if (column.highlighted) {
                currentTimeLegendColor
            } else {
                legendTextColor
            }
            currentText = column.legend
            textWidth = legendTopTextPaint.measureText(currentText)
            textLeft = chartLeftBound +
                columnWidth * index +
                columnWidth / 2 -
                textWidth / 2

            canvas.drawText(
                currentText,
                textLeft,
                chartTopBound - legendTopTextPadding,
                legendTopTextPaint,
            )
        }

        canvas.restore()
    }

    @SuppressLint("UseKtx")
    private fun drawSideLegend(canvas: Canvas) {
        // hourPosition already respects the reverse order, so no
        // additional mirroring is needed here.
        fun Float.checkOverdraw(): Float {
            // If goes over the end - draw on top, and otherwise.
            return when {
                this > chartTopBound + chartHeight * scaleFactor -> this - chartHeight * scaleFactor
                this < chartTopBound -> this + chartHeight * scaleFactor
                else -> this
            }
        }

        val lineStep = chartHeight * hourInMillis / axisLen

        val selectedMinutesRange = availableMinutesRanges.firstOrNull {
            (lineStep * scaleFactor / (it.size + 1)) > (legendMinutesTextHeight + 2 * legendMinutesTextPadding)
        }.orEmpty()
        val minuteLineStep = lineStep / (selectedMinutesRange.size + 1)

        canvas.save()
        canvas.translate(0f, panFactor)

        // Draw current time
        currentTime?.let { currentTime ->
            if (currentTime > axisLen) return@let
            val currentTimeY = hourPosition(currentTime).checkOverdraw()

            canvas.drawLine(
                0f,
                currentTimeY,
                chartRightBound + legendTextPadding,
                currentTimeY,
                currentTimelinePaint,
            )
        }

        hours.forEach { hour ->
            val currentY = hourPosition(hour.coordinate).checkOverdraw()

            // Draw hour line
            canvas.drawLine(
                chartLeftBound,
                currentY,
                chartRightBound,
                currentY,
                linePaint,
            )

            // Draw hour text
            val textCenterY: Float = (currentY + legendTextHeight / 2)
                .coerceIn(
                    chartTopBound + legendTextHeight,
                    chartTopBound + chartHeight * scaleFactor,
                )
            canvas.drawText(
                hour.full,
                chartRightBound + legendTextPadding,
                textCenterY,
                legendTextPaint,
            )

            // Draw minute ticks for every hour, including the first one;
            // ticks outside the day window are dropped instead of being
            // wrapped to the opposite side of the chart.
            selectedMinutesRange.forEachIndexed { minuteIndex, minute ->
                // Minutes lie between this hour and the next one.
                val minuteCoordinate = hour.coordinate +
                    (minuteIndex + 1) * hourInMillis / (selectedMinutesRange.size + 1)
                if (minuteCoordinate >= axisLen) return@forEachIndexed
                val minuteDirection = if (reverseOrder) 1f else -1f
                val minuteCurrentY = (
                    currentY + minuteDirection * (minuteIndex + 1) * minuteLineStep * scaleFactor
                    ).checkOverdraw()

                // Draw minute line
                canvas.drawLine(
                    chartLeftBound,
                    minuteCurrentY,
                    chartRightBound,
                    minuteCurrentY,
                    lineSecondaryPaint,
                )

                // Draw minute text
                val minuteTextCenterY: Float = (minuteCurrentY + legendMinutesTextHeight / 2)
                    .coerceIn(
                        chartTopBound + legendMinutesTextHeight,
                        chartTopBound + chartHeight * scaleFactor,
                    )
                val minuteText = minute.toString()
                    .padStart(2, '0')
                val fullText = "${hour.short}:$minuteText"
                canvas.drawText(
                    fullText,
                    chartRightBound + legendTextPadding,
                    minuteTextCenterY,
                    legendMinutesTextPaint,
                )
            }
        }

        canvas.restore()
    }

    private fun initEditMode() {
        val records = recordsCount.takeIf { it != 0 } ?: 5
        val columns = columnsCount.takeIf { it != 0 } ?: 1
        if (isInEditMode) {
            var currentStart = 0L
            (0 until records)
                .map {
                    currentStart += hourInMillis * it
                    val start = currentStart
                    val end = currentStart + hourInMillis * (it + 1)
                    val record = RecordViewData.Tracked(
                        id = 1,
                        timeStartedTimestamp = start,
                        timeEndedTimestamp = end,
                        name = "Record $it",
                        tagName = "Tag $it",
                        timeStarted = "07:35",
                        timeFinished = "11:58",
                        duration = "5h 23m 3s",
                        durationTotal = "",
                        iconId = RecordTypeIcon.Image(R.drawable.unknown),
                        color = Color.RED,
                        comment = "Comment $it",
                    )
                    RecordsCalendarViewData.Point(
                        start = start,
                        end = end,
                        isSelected = it == 0,
                        data = RecordsCalendarViewData.Point.Data.RecordData(record),
                    )
                }.let {
                    val points = RecordsCalendarViewData.Points(
                        legend = "Sun",
                        highlighted = false,
                        data = it,
                    )
                    RecordsCalendarViewData(
                        currentTime = 18 * hourInMillis,
                        startOfDayShift = 0,
                        points = List(columns) { index ->
                            points.copy(highlighted = index == 0)
                        },
                        reverseOrder = reverseOrder,
                        shouldDrawTopLegends = true,
                        isMilitary = true,
                    )
                }.let(::setData)
        }
    }

    private fun processData(data: RecordsCalendarViewData.Points): Column {
        val res = mutableListOf<Data>()

        // Raw data.
        data.data.forEach { point ->
            res += Data(
                point = point,
                drawable = getIconDrawable(point.data.iconId),
            )
        }

        // Calculate intersections.
        res.map {
            CalendarIntersectionCalculator.Data(
                start = it.point.start,
                end = it.point.end,
                point = it,
            )
        }.let(
            CalendarIntersectionCalculator::execute,
        ).forEach {
            it.point.columnCount = it.columnCount
            it.point.columnNumber = it.columnNumber
        }

        return Column(
            legend = data.legend,
            highlighted = data.highlighted,
            data = res,
            slots = data.slots,
        )
    }

    private fun getIconDrawable(iconId: RecordTypeIcon): Drawable {
        return iconView
            .apply {
                itemIcon = iconId
                measureExactly(iconMaxSize)
            }
            .getBitmapFromView()
            .toDrawable(resources)
    }

    private fun getItemName(item: RecordsCalendarViewData.Point.Data): CharSequence {
        return if (item.tagName.isEmpty()) {
            item.name
        } else {
            val name = "${item.name} - ${item.tagName}"
            name.toSpannableString().setForegroundSpan(
                color = itemTagColor,
                start = item.name.length,
                length = name.length - item.name.length,
            )
        }
    }

    private fun getItemTimes(item: RecordsCalendarViewData.Point.Data): String {
        return when (val value = item.value) {
            is RecordViewData -> "${value.timeStarted} - ${value.timeFinished}"
            is RunningRecordViewData -> value.timeStarted
            else -> ""
        }
    }

    private fun onEventClick(event: MotionEvent) {
        val selectedData = findDataPoint(x = event.x, y = event.y)?.point?.data
        if (selectedData == null) {
            // No record at this position: check the timetable slots.
            val slot = slotBoxes.firstOrNull { (bounds, slotData) ->
                event.x > bounds.left && event.x < bounds.right &&
                    event.y > bounds.top && event.y < bounds.bottom
            }?.second ?: return
            slotClickListener(slot)
            return
        }
        val selected = selectedData
        resetSelectedRecordRunnable?.let(::removeCallbacks)
        selectedRecord = selected
        selectedRecordColor = getSelectedColor(selected)
        invalidate()
        resetSelectedRecordRunnable = Runnable {
            selectedRecord = null
            invalidate()
            resetSelectedRecordRunnable = null
        }.also {
            postDelayed(it, DELAY_DATA_LOAD_MS)
        }
        clickListener(selected.value)
    }

    private fun onEventLongClick(event: MotionEvent) {
        // A long press on a timetable slot opens the per date exceptions.
        val slot = slotBoxes.firstOrNull { (bounds, slotData) ->
            event.x > bounds.left && event.x < bounds.right &&
                event.y > bounds.top && event.y < bounds.bottom
        }?.second
        if (slot != null) {
            slotLongClickListener(slot)
            return
        }
        val selected = findDataPoint(x = event.x, y = event.y)?.point?.data
        if (selected != null) {
            resetSelectedRecordRunnable?.let(::removeCallbacks)
            resetSelectedRecordRunnable = null
            selectedRecord = selected
            animateSelectedRecord(selected)
            longClickListener(selected.value)
            return
        }
        // A long press on an empty chart area opens the day exceptions.
        emptyLongPressListener()
    }

    private fun onEventScaleStart() {
        isScaling = true
        if (isSwiping) lastPanFactor = panFactor
    }

    private fun onEventScaleChanged(newScale: Float) {
        parent.requestDisallowInterceptTouchEvent(true)
        scaleFactor *= newScale
        scaleFactor = scaleFactor.coerceAtLeast(1f)
        val currentScale = scaleFactor / lastScaleFactor
        panFactor = lastPanFactor * currentScale - (chartHeight * currentScale - chartHeight) / 2
        coercePan()
        invalidate()
    }

    private fun onEventScaleStop() {
        parent.requestDisallowInterceptTouchEvent(isSwiping)
        lastScaleFactor = scaleFactor
        lastPanFactor = panFactor
        isScaling = false
        shouldRebaseSwipeAfterScaleStop = isSwiping
    }

    private fun onEventSwipeStart() {
        isSwiping = true
        shouldRebaseSwipeAfterScaleStop = false
        swipeStartOffset = 0f
        swipeStartPanFactor = panFactor
    }

    @Suppress("UNUSED_PARAMETER")
    private fun onEventSwipe(
        offset: Float,
        direction: SwipeDetector.Direction,
        event: MotionEvent,
    ) {
        if (direction.isHorizontal() || isScaling) return
        // Keep swipe baseline in sync with active pinch to avoid handoff jumps.
        if (shouldRebaseSwipeAfterScaleStop) {
            shouldRebaseSwipeAfterScaleStop = false
            swipeStartOffset = offset
            swipeStartPanFactor = panFactor
            return
        }
        parent.requestDisallowInterceptTouchEvent(true)
        panFactor = swipeStartPanFactor + (offset - swipeStartOffset)
        coercePan()
        invalidate()
    }

    private fun onEventSwipeStop() {
        isSwiping = false
        shouldRebaseSwipeAfterScaleStop = false
        if (isScaling) return
        parent.requestDisallowInterceptTouchEvent(false)
        lastPanFactor = panFactor
    }

    private fun coercePan() {
        val maxPanAvailable = chartHeight * scaleFactor - chartHeight
        panFactor = panFactor.coerceIn(-maxPanAvailable, 0f)
    }

    private fun findDataPoint(
        x: Float,
        y: Float,
    ): Data? {
        return data.flatMap(Column::data).firstOrNull {
            it.boxLeft < x && it.boxTop < y && it.boxRight > x && it.boxBottom > y
        }
    }

    private fun getTextView(
        textColor: Int,
        typeface: Typeface,
        widthLayoutParams: Int,
    ): AppCompatTextView {
        return AppCompatTextView(context).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_PX, nameTextSize)
            setTextColor(textColor)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            this.typeface = typeface
            layoutParams = ViewGroup.LayoutParams(
                widthLayoutParams, ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
    }

    private fun animateSelectedRecord(
        selectedRecord: RecordsCalendarViewData.Point.Data,
    ) {
        val from = selectedRecord.color
        val to = getSelectedColor(selectedRecord)
        val animator = ValueAnimator.ofObject(ArgbEvaluator(), from, to)

        animator.duration = CLICK_ANIMATION_DURATION_MS
        animator.repeatCount = 1
        animator.repeatMode = ValueAnimator.REVERSE
        animator.addUpdateListener {
            selectedRecordColor = it.animatedValue as? Int
                ?: return@addUpdateListener
            invalidate()
        }
        animator.start()
    }

    private fun getSelectedColor(data: RecordsCalendarViewData.Point.Data): Int {
        return ColorUtils.normalizeLightness(
            color = data.color,
            factor = 0.2f,
        )
    }

    private fun calculateHoursData() {
        // Visible hours with their coordinate in the day window
        // (milliseconds from the shifted day start); hours outside the
        // window are dropped.
        val seenCoordinates = mutableSetOf<Long>()
        val visible = (0..24).mapNotNull { hour ->
            val coordinate = (hour * hourInMillis - startOfDayShift + dayInMillis) % dayInMillis
            // The window end itself gets no label; it coincides with the
            // chart border and would wrap around due to rounding.
            if (coordinate >= axisLen || !seenCoordinates.add(coordinate)) {
                null
            } else {
                HourLegend(
                    short = hour.toString().padStart(2, '0'),
                    full = formatHourLabel(hour),
                    coordinate = coordinate,
                )
            }
        }

        hours = if (reverseOrder) {
            visible.sortedBy { it.coordinate }
        } else {
            visible.sortedByDescending { it.coordinate }
        }
    }

    private fun formatHourLabel(hour: Int): String {
        return if (isMilitary) {
            "${hour.toString().padStart(2, '0')}:00"
        } else {
            val isAfterMidday = hour > 12
            val hourText = (if (isAfterMidday) hour - 12 else hour)
                .toString().padStart(2, '0')
            context.getString(
                R.string.separator_template,
                hourText,
                if (isAfterMidday) "pm" else "am",
            )
        }
    }

    /**
     * Y position of a window coordinate (milliseconds from day start)
     * without pan; the legend canvas translation adds the pan.
     */
    private fun hourPosition(coordinate: Long): Float {
        return if (reverseOrder) {
            chartTopBound + chartHeight * scaleFactor * coordinate / axisLen
        } else {
            chartTopBound + chartHeight * scaleFactor * (axisLen - coordinate) / axisLen
        }
    }

    private class HourLegend(
        val short: String,
        val full: String,
        val coordinate: Long,
    )

    private fun View.measureText(
        width: Int,
        widthSpec: Int,
        height: Int = 0,
        heightSpec: Int = MeasureSpec.UNSPECIFIED,
    ) {
        val specWidth = MeasureSpec.makeMeasureSpec(width, widthSpec)
        val specHeight = MeasureSpec.makeMeasureSpec(height, heightSpec)
        measure(specWidth, specHeight)
        layout(0, 0, measuredWidth, measuredHeight)
    }

    private class Column(
        val legend: String,
        val highlighted: Boolean,
        val data: List<Data>,
        val slots: List<RecordsCalendarViewData.Slot> = emptyList(),
    )

    private class Data(
        val point: RecordsCalendarViewData.Point,
        val drawable: Drawable? = null,
        // Set after the fact.
        var columnCount: Int = 1,
        var columnNumber: Int = 1,
        var boxLeft: Float = 0f,
        var boxTop: Float = 0f,
        var boxRight: Float = 0f,
        var boxBottom: Float = 0f,
    )

    @Parcelize
    private class SavedState(
        val superSavedState: Parcelable?,
        val scaleFactor: Float,
        val lastScaleFactor: Float,
        val panFactor: Float,
        val lastPanFactor: Float,
    ) : BaseSavedState(superSavedState)

    data class ScaleState(
        val scaleFactor: Float,
        val panFactor: Float,
    )

    companion object {
        private const val SLOT_ALPHA = 60
        private const val CLICK_ANIMATION_DURATION_MS: Long = 250L
    }
}