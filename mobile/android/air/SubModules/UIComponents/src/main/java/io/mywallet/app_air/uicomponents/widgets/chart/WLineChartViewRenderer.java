package io.mywallet.app_air.uicomponents.widgets.chart;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;

import com.github.mikephil.charting.animation.ChartAnimator;
import com.github.mikephil.charting.charts.LineChart;
import com.github.mikephil.charting.data.Entry;
import com.github.mikephil.charting.highlight.Highlight;
import com.github.mikephil.charting.interfaces.datasets.ILineDataSet;
import com.github.mikephil.charting.renderer.LineChartRenderer;
import com.github.mikephil.charting.utils.Transformer;
import com.github.mikephil.charting.utils.ViewPortHandler;

import java.util.List;

public class WLineChartViewRenderer extends LineChartRenderer {
    public int grayColor = Color.GRAY;
    protected Path cubicPathRight = new Path();
    private final Paint morphFillPaint = new Paint();
    LineChart lineChart;

    public WLineChartViewRenderer(LineChart lineChart,
                                  ChartAnimator animator,
                                  ViewPortHandler viewPortHandler) {
        super(lineChart, animator, viewPortHandler);
        this.lineChart = lineChart;
        morphFillPaint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.DST_IN));
    }

    @Override
    public void drawData(Canvas c) {
        // Draw datasets in drawExtras, after the chart restores its content clip.
    }

    @Override
    public void drawExtras(Canvas c) {
        super.drawData(c);
        super.drawExtras(c);
    }

    @Override
    protected void drawDataSet(Canvas c, ILineDataSet dataSet) {
        super.drawDataSet(c, dataSet);
        // The datasets are drawn into a bitmap, which the chart then draws with this paint: a translucent last
        // dataset would fade every line
        mRenderPaint.setAlpha(255);
    }

    @Override
    protected void drawCubicBezier(ILineDataSet dataSet) {
        Highlight[] highlights = lineChart.getHighlighted();
        boolean isHighlighted = highlights != null && highlights.length > 0;
        float highlightedX = -1;
        if (isHighlighted) {
            highlightedX = highlights[0].getX();
        }

        float phaseY = mAnimator.getPhaseY();

        Transformer trans = mChart.getTransformer(dataSet.getAxisDependency());

        mXBounds.set(mChart, dataSet);

        float intensity = dataSet.getCubicIntensity();
        float minY = dataSet.getYMin();
        float maxY = dataSet.getYMax();

        cubicPath.reset();
        cubicPathRight.reset();

        if (mXBounds.range >= 1) {

            float prevDx = 0f;
            float prevDy = 0f;
            float curDx = 0f;
            float curDy = 0f;

            // Take an extra point from the left, and an extra from the right.
            // That's because we need 4 points for a cubic bezier (cubic=4), otherwise we get lines moving and doing weird stuff on the edges of the chart.
            // So in the starting `prev` and `cur`, go -2, -1
            // And in the `lastIndex`, add +1

            final int firstIndex = mXBounds.min + 1;
            final int lastIndex = mXBounds.min + mXBounds.range;

            Entry prevPrev;
            Entry prev = dataSet.getEntryForIndex(Math.max(firstIndex - 2, 0));
            Entry cur = dataSet.getEntryForIndex(Math.max(firstIndex - 1, 0));
            Entry next = cur;
            int nextIndex = -1;

            if (cur == null) return;

            // A data set that starts after the highlighted point lies entirely past it
            Path currentPath = isPastHighlight(dataSet, highlightedX) ? cubicPathRight : cubicPath;
            // let the spline start
            currentPath.moveTo(cur.getX(), cur.getY() * phaseY);

            for (int j = mXBounds.min + 1; j <= lastIndex; j++) {
                if (cur.getX() == highlightedX &&
                    currentPath != cubicPathRight) {
                    currentPath = cubicPathRight;
                    currentPath.moveTo(cur.getX(), cur.getY() * phaseY);
                }

                prevPrev = prev;
                prev = cur;
                cur = nextIndex == j ? next : dataSet.getEntryForIndex(j);

                nextIndex = j + 1 < dataSet.getEntryCount() ? j + 1 : j;
                next = dataSet.getEntryForIndex(nextIndex);

                prevDx = (cur.getX() - prevPrev.getX()) * intensity;
                prevDy = (cur.getY() - prevPrev.getY()) * intensity;
                curDx = (next.getX() - prev.getX()) * intensity;
                curDy = (next.getY() - prev.getY()) * intensity;

                if (dataSet instanceof WMorphLineDataSet) {
                    // Next to a much wider step a handle would reach past its own step, and the line would loop back
                    float step = cur.getX() - prev.getX();
                    float prevScale = prevDx > step ? step / prevDx : 1f;
                    float curScale = curDx > step ? step / curDx : 1f;
                    prevDx *= prevScale;
                    prevDy *= prevScale;
                    curDx *= curScale;
                    curDy *= curScale;
                }

                float prevControlY = Math.max(minY, Math.min(maxY, prev.getY() + prevDy));
                float curControlY = Math.max(minY, Math.min(maxY, cur.getY() - curDy));

                currentPath.cubicTo(prev.getX() + prevDx, prevControlY * phaseY,
                    cur.getX() - curDx,
                    curControlY * phaseY, cur.getX(), cur.getY() * phaseY);
            }
        }

        // if filled is enabled, close the path
        if (dataSet.isDrawFilledEnabled() && !isPastHighlight(dataSet, highlightedX)) {

            cubicFillPath.reset();
            cubicFillPath.addPath(cubicPath);
            drawCubicFill(mBitmapCanvas, dataSet, cubicFillPath, trans, mXBounds);
        }

        mRenderPaint.setColor(dataSet.getColor());
        if (dataSet instanceof WMorphLineDataSet) {
            mRenderPaint.setShader(createAlphaShader((WMorphLineDataSet) dataSet, trans, dataSet.getColor()));
        }

        mRenderPaint.setStyle(Paint.Style.STROKE);

        trans.pathValueToPixel(cubicPath);

        mBitmapCanvas.drawPath(cubicPath, mRenderPaint);

        if (highlightedX >= 0) {
            int originalColor = mRenderPaint.getColor();
            int lineColor = dataSet.getColor();
            int translucentColor = Color.argb(64, Color.red(lineColor), Color.green(lineColor), Color.blue(lineColor));
            mRenderPaint.setColor(translucentColor);
            trans.pathValueToPixel(cubicPathRight);
            mBitmapCanvas.drawPath(cubicPathRight, mRenderPaint);
            mRenderPaint.setColor(originalColor);
        }

        mRenderPaint.setPathEffect(null);
        mRenderPaint.setShader(null);
    }

    /** {@code color} at the opacity the line has along x */
    private static Shader createAlphaShader(WMorphLineDataSet dataSet, Transformer trans, int color) {
        List<WMorphLineDataSet.AlphaStop> stops = dataSet.getAlphaStops();
        int count = stops.size();
        float[] points = new float[count * 2];
        int[] colors = new int[count];
        for (int i = 0; i < count; i++) {
            points[i * 2] = stops.get(i).getX();
            int alpha = Math.round(Color.alpha(color) * stops.get(i).getAlpha());
            colors[i] = (color & 0x00FFFFFF) | (alpha << 24);
        }
        trans.pointValuesToPixel(points);
        float start = points[0];
        float width = points[count * 2 - 2] - start;
        if (width <= 0f) {
            // One opacity, or a step between two
            return new LinearGradient(start - 0.5f, 0f, start + 0.5f, 0f, colors[0], colors[count - 1], Shader.TileMode.CLAMP);
        }
        float[] positions = new float[count];
        for (int i = 0; i < count; i++) positions[i] = (points[i * 2] - start) / width;
        return new LinearGradient(start, 0f, start + width, 0f, colors, positions, Shader.TileMode.CLAMP);
    }

    /** Draws the fill at the opacity the line has along x */
    private void drawMorphFill(Canvas c, Path path, Drawable fill, WMorphLineDataSet dataSet, Transformer trans) {
        RectF content = mViewPortHandler.getContentRect();
        int layer = c.saveLayer(content, null);
        drawFilledPath(c, path, fill);
        morphFillPaint.setShader(createAlphaShader(dataSet, trans, Color.BLACK));
        c.drawRect(content, morphFillPaint);
        c.restoreToCount(layer);
    }

    private static boolean isPastHighlight(ILineDataSet dataSet, float highlightedX) {
        return highlightedX >= 0 && dataSet.getEntryCount() > 0 && highlightedX < dataSet.getEntryForIndex(0).getX();
    }

    @Override
    protected void drawCubicFill(Canvas c, ILineDataSet dataSet, Path spline, Transformer trans, XBounds bounds) {
        Highlight[] highlights = lineChart.getHighlighted();
        boolean isHighlighted = highlights != null && highlights.length > 0;
        float highlightedX = -1;
        if (isHighlighted) {
            highlightedX = highlights[0].getX();
        }

        float fillMin = dataSet.getFillFormatter()
            .getFillLinePosition(dataSet, mChart);

        float lastX = dataSet.getEntryForIndex(bounds.min + bounds.range).getX();
        spline.lineTo(highlightedX > -1 ? Math.min(highlightedX, lastX) : lastX, fillMin);
        spline.lineTo(dataSet.getEntryForIndex(bounds.min).getX(), fillMin);
        spline.close();

        trans.pathValueToPixel(spline);

        final Drawable drawable = dataSet.getFillDrawable();
        if (drawable != null && dataSet instanceof WMorphLineDataSet) {

            drawMorphFill(c, spline, drawable, (WMorphLineDataSet) dataSet, trans);
        } else if (drawable != null) {

            drawFilledPath(c, spline, drawable);
        } else {

            drawFilledPath(c, spline, dataSet.getFillColor(), dataSet.getFillAlpha());
        }
    }

}
