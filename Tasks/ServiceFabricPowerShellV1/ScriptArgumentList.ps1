# Converts the ScriptArguments input into a command that invokes the user script with
# the argument values passed through a variable:
#   & $scriptPath -Name:$scriptArgumentValues[0] -Force $scriptArgumentValues[1]
# Parameter names are kept as written, so binding (including $args and switches) works
# the same way as before, while the values are passed as data and are never evaluated
# as part of a generated PowerShell command.
#
# Supported argument values: bare words, quoted strings, numbers, $true, $false, $null,
# $env: variables (also inside double-quoted strings), and arrays/hashtables made of these.
# Anything else (commands, sub-expressions, other variables, script blocks, multiple
# statements, pipelines or redirections) is rejected.
function ConvertTo-ScriptArgumentList {
    [CmdletBinding()]
    param(
        [string]$ScriptArguments,
        [string]$ScriptPathVariableName = 'scriptPath',
        [string]$ValuesVariableName = 'scriptArgumentValues'
    )

    function New-UnsupportedArgumentsError([string]$Reason, [System.Management.Automation.Language.Ast]$Ast) {
        $exception = New-Object System.Exception (Get-VstsLocString -Key UnsupportedScriptArguments0 -ArgumentList $ScriptArguments)
        $exception.Data['Reason'] = $Reason
        if ($Ast) {
            $exception.Data['AstType'] = $Ast.GetType().Name
        }

        $exception
    }

    function Test-IsEnvironmentVariable([System.Management.Automation.Language.Ast]$Ast) {
        $Ast -is [System.Management.Automation.Language.VariableExpressionAst] -and
            !$Ast.Splatted -and
            $Ast.VariablePath.DriveName -eq 'env'
    }

    function Get-EnvironmentVariableValue([System.Management.Automation.Language.VariableExpressionAst]$Ast) {
        [System.Environment]::GetEnvironmentVariable($Ast.VariablePath.UserPath.Split(':', 2)[1])
    }

    function Get-ExpandableStringValue([System.Management.Automation.Language.ExpandableStringExpressionAst]$Ast) {
        $text = $Ast.Extent.Text
        $offset = $Ast.Extent.StartOffset
        $markerPrefix = 'envmarker' + [guid]::NewGuid().ToString('N')
        $replacements = @{ }
        $nestedExpressions = @($Ast.NestedExpressions | Sort-Object { $_.Extent.StartOffset } -Descending)
        for ($n = 0; $n -lt $nestedExpressions.Count; $n++) {
            $nestedExpression = $nestedExpressions[$n]
            if (!(Test-IsEnvironmentVariable $nestedExpression)) {
                throw (New-UnsupportedArgumentsError -Reason 'ExpandableString' -Ast $nestedExpression)
            }

            $marker = "$markerPrefix$n" + 'x'
            $replacements[$marker] = [string](Get-EnvironmentVariableValue $nestedExpression)
            $start = $nestedExpression.Extent.StartOffset - $offset
            $text = $text.Substring(0, $start) + $marker + $text.Substring($start + $nestedExpression.Extent.Text.Length)
        }

        $tokens = $null
        $parseErrors = $null
        $constantAst = [System.Management.Automation.Language.Parser]::ParseInput("& placeholder $text", [ref]$tokens, [ref]$parseErrors)
        $constant = $null
        if (!$parseErrors -and $constantAst.EndBlock.Statements.Count -eq 1) {
            $elements = $constantAst.EndBlock.Statements[0].PipelineElements[0].CommandElements
            if ($elements.Count -eq 2) {
                $constant = $elements[1]
            }
        }

        if ($constant -isnot [System.Management.Automation.Language.StringConstantExpressionAst]) {
            throw (New-UnsupportedArgumentsError -Reason 'ExpandableString' -Ast $Ast)
        }

        $value = $constant.Value
        foreach ($marker in $replacements.Keys) {
            $value = $value.Replace($marker, $replacements[$marker])
        }

        return $value
    }

    function Get-ArgumentValue([System.Management.Automation.Language.Ast]$Ast) {
        $scriptBlocks = $Ast.FindAll({ $args[0] -is [System.Management.Automation.Language.ScriptBlockExpressionAst] }, $true)
        if (@($scriptBlocks).Count) {
            throw (New-UnsupportedArgumentsError -Reason 'ScriptBlock')
        }

        if ($Ast -is [System.Management.Automation.Language.StringConstantExpressionAst] -and
            $Ast.StringConstantType -eq [System.Management.Automation.Language.StringConstantType]::BareWord -and
            $Ast.Value -eq '--%') {
            throw (New-UnsupportedArgumentsError -Reason 'StopParsing')
        }

        Get-LiteralValue $Ast
    }

    function Get-StatementExpression([System.Management.Automation.Language.StatementAst]$Statement) {
        $pipeline = $Statement -as [System.Management.Automation.Language.PipelineAst]
        if ($pipeline -and $pipeline.PipelineElements.Count -eq 1) {
            $commandExpression = $pipeline.PipelineElements[0] -as [System.Management.Automation.Language.CommandExpressionAst]
            if ($commandExpression -and !$commandExpression.Redirections.Count) {
                return $commandExpression.Expression
            }
        }

        throw (New-UnsupportedArgumentsError -Reason 'NonConstantValue' -Ast $Statement)
    }

    function Get-LiteralValue([System.Management.Automation.Language.Ast]$Ast) {
        if (Test-IsEnvironmentVariable $Ast) {
            return Get-EnvironmentVariableValue $Ast
        }

        if ($Ast -is [System.Management.Automation.Language.ExpandableStringExpressionAst]) {
            return Get-ExpandableStringValue $Ast
        }

        if ($Ast -is [System.Management.Automation.Language.ArrayLiteralAst]) {
            $items = New-Object System.Collections.Generic.List[object]
            foreach ($elementAst in $Ast.Elements) {
                $items.Add((Get-LiteralValue $elementAst))
            }

            return , $items.ToArray()
        }

        if ($Ast -is [System.Management.Automation.Language.ArrayExpressionAst]) {
            if ($Ast.SubExpression.Traps) {
                throw (New-UnsupportedArgumentsError -Reason 'NonConstantValue' -Ast $Ast)
            }

            $items = New-Object System.Collections.Generic.List[object]
            foreach ($statement in $Ast.SubExpression.Statements) {
                $value = Get-LiteralValue (Get-StatementExpression $statement)
                $enumerable = [System.Management.Automation.LanguagePrimitives]::GetEnumerable($value)
                if ($null -ne $enumerable) {
                    foreach ($item in $enumerable) {
                        $items.Add($item)
                    }
                }
                else {
                    $items.Add($value)
                }
            }

            return , $items.ToArray()
        }

        if ($Ast -is [System.Management.Automation.Language.HashtableAst]) {
            $hashtable = @{ }
            foreach ($pair in $Ast.KeyValuePairs) {
                $key = Get-LiteralValue $pair.Item1
                $hashtable[$key] = Get-LiteralValue (Get-StatementExpression $pair.Item2)
            }

            return , $hashtable
        }

        try {
            return , $Ast.SafeGetValue()
        }
        catch {
            throw (New-UnsupportedArgumentsError -Reason 'NonConstantValue' -Ast $Ast)
        }
    }

    function Get-InvocationCommandAst([string]$Text) {
        $tokens = $null
        $parseErrors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$parseErrors)
        if ($parseErrors) {
            throw (New-UnsupportedArgumentsError -Reason 'ParseError')
        }

        if ($ast.EndBlock.Statements.Count -ne 1 -or $ast.EndBlock.Traps) {
            throw (New-UnsupportedArgumentsError -Reason 'MultipleStatements')
        }

        $pipelineAst = $ast.EndBlock.Statements[0] -as [System.Management.Automation.Language.PipelineAst]
        if ($pipelineAst -and $pipelineAst.PipelineElements.Count -ne 1) {
            throw (New-UnsupportedArgumentsError -Reason 'Pipeline')
        }

        $commandAst = $null
        if ($pipelineAst) {
            $commandAst = $pipelineAst.PipelineElements[0] -as [System.Management.Automation.Language.CommandAst]
        }

        if (!$commandAst -or
            $commandAst.InvocationOperator -ne [System.Management.Automation.Language.TokenKind]::Ampersand) {
            throw (New-UnsupportedArgumentsError -Reason 'InvalidStructure')
        }

        if ($commandAst.Redirections.Count) {
            throw (New-UnsupportedArgumentsError -Reason 'Redirection')
        }

        return $commandAst
    }

    function Test-IsValuePlaceholder([System.Management.Automation.Language.Ast]$Ast, [int]$Index) {
        $Ast -is [System.Management.Automation.Language.IndexExpressionAst] -and
            $Ast.Target -is [System.Management.Automation.Language.VariableExpressionAst] -and
            $Ast.Target.VariablePath.UserPath -eq $ValuesVariableName -and
            $Ast.Index -is [System.Management.Automation.Language.ConstantExpressionAst] -and
            $Ast.Index.Value -is [int] -and
            $Ast.Index.Value -eq $Index
    }

    function Test-GeneratedCommand([string]$Command, [System.Management.Automation.Language.CommandAst]$Source) {
        try {
            $generated = Get-InvocationCommandAst $Command
        }
        catch {
            return $false
        }

        if ($generated.CommandElements.Count -ne $Source.CommandElements.Count) {
            return $false
        }

        $firstElement = $generated.CommandElements[0]
        if ($firstElement -isnot [System.Management.Automation.Language.VariableExpressionAst] -or
            $firstElement.VariablePath.UserPath -ne $ScriptPathVariableName) {
            return $false
        }

        $valueIndex = 0
        for ($i = 1; $i -lt $Source.CommandElements.Count; $i++) {
            $sourceElement = $Source.CommandElements[$i]
            $generatedElement = $generated.CommandElements[$i]
            if ($sourceElement -isnot [System.Management.Automation.Language.CommandParameterAst]) {
                if (!(Test-IsValuePlaceholder $generatedElement $valueIndex)) {
                    return $false
                }

                $valueIndex++
                continue
            }

            if ($generatedElement -isnot [System.Management.Automation.Language.CommandParameterAst] -or
                $generatedElement.ParameterName -cne $sourceElement.ParameterName -or
                $generatedElement.Extent.Text.EndsWith(':') -ne $sourceElement.Extent.Text.EndsWith(':') -or
                [bool]$generatedElement.Argument -ne [bool]$sourceElement.Argument) {
                return $false
            }

            if ($sourceElement.Argument) {
                if (!(Test-IsValuePlaceholder $generatedElement.Argument $valueIndex)) {
                    return $false
                }

                $valueIndex++
            }
        }

        return $true
    }

    $values = New-Object System.Collections.Generic.List[object]
    $commandParts = New-Object System.Collections.Generic.List[string]
    $commandParts.Add("& `$$ScriptPathVariableName")
    $parameterCount = 0
    $commandAst = $null

    if (![string]::IsNullOrWhiteSpace($ScriptArguments)) {
        $commandAst = Get-InvocationCommandAst "& placeholder $ScriptArguments"
        $elements = $commandAst.CommandElements
        for ($i = 1; $i -lt $elements.Count; $i++) {
            $element = $elements[$i]
            if ($element -isnot [System.Management.Automation.Language.CommandParameterAst]) {
                $values.Add((Get-ArgumentValue $element))
                $commandParts.Add("`$$ValuesVariableName[$($values.Count - 1)]")
                continue
            }

            $parameterCount++
            if ($element.Argument) {
                $values.Add((Get-ArgumentValue $element.Argument))
                $commandParts.Add("-$($element.ParameterName):`$$ValuesVariableName[$($values.Count - 1)]")
            }
            elseif ($element.Extent.Text.EndsWith(':')) {
                $commandParts.Add("-$($element.ParameterName):")
            }
            else {
                $commandParts.Add("-$($element.ParameterName)")
            }
        }
    }

    $command = $commandParts -join ' '
    if ($commandAst -and !(Test-GeneratedCommand -Command $command -Source $commandAst)) {
        throw (New-UnsupportedArgumentsError -Reason 'InvalidParameterName')
    }

    return New-Object psobject -Property @{
        Command = $command
        Values = $values.ToArray()
        ParameterCount = $parameterCount
    }
}

function Publish-ScriptArgumentListTelemetry {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [ValidateSet('FilePath', 'InlineScript')]
        [string]$ScriptType,
        [object]$ArgumentList,
        [System.Management.Automation.ErrorRecord]$ErrorRecord
    )

    $telemetry = @{
        argumentListInvocation = $true
        scriptType = $ScriptType
        rejected = $null -ne $ErrorRecord
    }

    if ($ArgumentList) {
        $telemetry.parameterCount = [int]$ArgumentList.ParameterCount
        $telemetry.valueCount = @($ArgumentList.Values).Count
    }

    if ($ErrorRecord) {
        $knownReasons = @('ParseError', 'MultipleStatements', 'Pipeline', 'InvalidStructure', 'Redirection',
            'ScriptBlock', 'StopParsing', 'ExpandableString', 'NonConstantValue', 'InvalidParameterName')
        $reason = [string]$ErrorRecord.Exception.Data['Reason']
        $telemetry.reason = if ($knownReasons -ccontains $reason) { $reason } else { 'Unexpected' }
        $astType = [string]$ErrorRecord.Exception.Data['AstType']
        if ($astType -cmatch '^[A-Za-z]+Ast$') {
            $telemetry.astType = $astType
        }
    }

    $telemetryJson = $telemetry | ConvertTo-Json -Compress
    Write-Host "##vso[telemetry.publish area=TaskHub;feature=ServiceFabricPowerShellV1]$telemetryJson"
}