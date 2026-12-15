package com.example.util.simpletimetracker.feature_dialogs.recordTagValueSelection.viewModel

import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.feature_base_adapter.commentField.CommentFieldViewData
import com.example.util.simpletimetracker.feature_dialogs.recordTagValueSelection.interactor.RecordTagValueSelectionViewDataInteractor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock

class RecordTagValueSelectionViewModelTest {

    private val resourceRepo: ResourceRepo = mock {
        on { getString(any()) } doReturn "Value"
        on { getDimenInDp(any()) } doReturn 16
    }

    private val viewModel = RecordTagValueSelectionViewModel(
        recordTagValueSelectionViewDataInteractor = RecordTagValueSelectionViewDataInteractor(resourceRepo),
    )

    @Test
    fun `parseDecimalValue accepts both dot and comma decimal separators`() {
        assertEquals(2.5, viewModel.parseDecimalValue("2.5")!!, 0.0001)
        assertEquals(2.5, viewModel.parseDecimalValue("2,5")!!, 0.0001)
        assertEquals(7.5, viewModel.parseDecimalValue(" 7,5 ")!!, 0.0001)
        assertEquals(5.0, viewModel.parseDecimalValue("5")!!, 0.0001)
        assertEquals(0.0, viewModel.parseDecimalValue("0")!!, 0.0001)
        assertNull(viewModel.parseDecimalValue(""))
        assertNull(viewModel.parseDecimalValue("abc"))
    }

    @Test
    fun `viewData interactor formats whole initial values without trailing dot zero`() {
        val interactor = RecordTagValueSelectionViewDataInteractor(resourceRepo)
        val wholeField = interactor.loadViewData(value = 5.0, fromCommentChange = false)
            .single() as CommentFieldViewData
        val decimalField = interactor.loadViewData(value = 2.5, fromCommentChange = false)
            .single() as CommentFieldViewData
        val emptyField = interactor.loadViewData(value = null, fromCommentChange = false)
            .single() as CommentFieldViewData

        assertEquals("5", wholeField.text)
        assertEquals("2.5", decimalField.text)
        assertEquals("", emptyField.text)
    }
}
